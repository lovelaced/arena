//! # Duels
//!
//! Provably fair head-to-head games with BRAGGOT on the line, settled by
//! commit-reveal so nobody can cheat:
//!
//! 1. `challenge` — challenger picks an opponent, a game, and a stake (held).
//! 2. `accept` — opponent matches the stake (held).
//! 3. `commit` — both submit `blake2_256(SCALE(duel_id, who, move, salt))`.
//! 4. `reveal` — both reveal `(move, salt)`; the chain verifies and settles:
//!    winner takes the whole pot and scores points; ties refund both.
//!
//! Every phase has a deadline. `claim_timeout` punishes whoever stalled:
//! an unaccepted challenge refunds, an unanswered commit/reveal forfeits the
//! staller's stake to the other player. Chickening out costs you.

#![cfg_attr(not(feature = "std"), no_std)]

pub use pallet::*;

#[cfg(test)]
mod tests;

#[frame::pallet]
pub mod pallet {
	use arena_common::{AwardPoints, CrewInterface, GameKind, GameResult, PointsReason, RecordResult};
	use frame::prelude::{fungible::MutateHold as _, *};

	pub type BalanceOf<T> =
		<<T as Config>::Currency as fungible::Inspect<<T as frame_system::Config>::AccountId>>::Balance;

	#[pallet::config]
	pub trait Config: frame_system::Config {
		#[allow(deprecated)]
		type RuntimeEvent: From<Event<Self>> + IsType<<Self as frame_system::Config>::RuntimeEvent>;

		/// The native currency. Stakes are placed on hold.
		type Currency: fungible::Inspect<Self::AccountId>
			+ fungible::Mutate<Self::AccountId>
			+ fungible::MutateHold<Self::AccountId, Reason = Self::RuntimeHoldReason>;

		/// Overarching hold reason.
		type RuntimeHoldReason: From<HoldReason>;

		/// Membership check.
		type Crew: CrewInterface<Self::AccountId>;

		/// Points sink.
		type Scoreboard: AwardPoints<Self::AccountId>;

		/// History sink: who beat whom.
		type Chronicle: RecordResult<Self::AccountId>;

		/// Blocks each phase may take before `claim_timeout` applies.
		#[pallet::constant]
		type PhaseTimeout: Get<BlockNumberFor<Self>>;

		/// Points for winning a duel.
		#[pallet::constant]
		type WinPoints: Get<u32>;
	}

	#[pallet::pallet]
	pub struct Pallet<T>(_);

	/// A hold reason for staked duel funds.
	#[pallet::composite_enum]
	pub enum HoldReason {
		/// Funds staked on an open duel.
		DuelStake,
	}

	#[derive(
		Clone, Copy, PartialEq, Eq, Debug, Encode, Decode, DecodeWithMemTracking, TypeInfo,
		MaxEncodedLen,
	)]
	pub enum Game {
		/// Moves: 0 = rock, 1 = paper, 2 = scissors.
		RockPaperScissors,
		/// Moves: 0 = heads, 1 = tails. Challenger calls; opponent's coin.
		/// Win rule: if moves match, challenger wins; else opponent wins.
		CoinFlip,
	}

	impl Game {
		pub fn max_move(&self) -> u8 {
			match self {
				Game::RockPaperScissors => 2,
				Game::CoinFlip => 1,
			}
		}
	}

	#[derive(
		Clone, Copy, PartialEq, Eq, Debug, Encode, Decode, DecodeWithMemTracking, TypeInfo,
		MaxEncodedLen,
	)]
	pub enum Phase {
		AwaitingAccept,
		Committing,
		Revealing,
	}

	#[derive(
		Encode, Decode, DecodeWithMemTracking, MaxEncodedLen, TypeInfo, CloneNoBound,
		PartialEqNoBound, DebugNoBound,
	)]
	#[scale_info(skip_type_params(T))]
	pub struct Duel<T: Config> {
		pub challenger: T::AccountId,
		pub opponent: T::AccountId,
		pub stake: BalanceOf<T>,
		pub game: Game,
		pub phase: Phase,
		/// [challenger, opponent]
		pub commits: [Option<[u8; 32]>; 2],
		/// [challenger, opponent]
		pub reveals: [Option<u8>; 2],
		/// Current phase deadline.
		pub deadline: BlockNumberFor<T>,
	}

	#[pallet::storage]
	pub type NextDuelId<T: Config> = StorageValue<_, u64, ValueQuery>;

	#[pallet::storage]
	pub type Duels<T: Config> = StorageMap<_, Blake2_128Concat, u64, Duel<T>>;

	#[pallet::event]
	#[pallet::generate_deposit(pub(super) fn deposit_event)]
	pub enum Event<T: Config> {
		Challenged {
			id: u64,
			challenger: T::AccountId,
			opponent: T::AccountId,
			game: Game,
			stake: BalanceOf<T>,
		},
		Accepted { id: u64 },
		Committed { id: u64, who: T::AccountId },
		Revealed { id: u64, who: T::AccountId, mv: u8 },
		/// Winner takes the pot. `None` means a tie (stakes refunded).
		Settled { id: u64, winner: Option<T::AccountId> },
		/// A stalled duel was claimed; the staller forfeited.
		TimedOut { id: u64, forfeited_by: Option<T::AccountId> },
		Cancelled { id: u64 },
	}

	#[pallet::error]
	pub enum Error<T> {
		NotMember,
		/// You can't duel yourself.
		SelfDuel,
		NoDuel,
		/// Not a party to this duel.
		NotYourDuel,
		/// Action doesn't match the duel's phase.
		WrongPhase,
		/// Move out of range for this game.
		BadMove,
		AlreadyCommitted,
		AlreadyRevealed,
		/// Reveal doesn't match the commitment.
		CommitMismatch,
		/// Deadline hasn't passed yet.
		NotTimedOut,
		/// Stake must be positive.
		ZeroStake,
	}

	#[pallet::call]
	impl<T: Config> Pallet<T> {
		/// Challenge a fellow member. Your stake goes on hold immediately.
		#[pallet::call_index(0)]
		#[pallet::weight(Weight::from_parts(50_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(4, 3)))]
		pub fn challenge(
			origin: OriginFor<T>,
			opponent: T::AccountId,
			game: Game,
			stake: BalanceOf<T>,
		) -> DispatchResult {
			let challenger = ensure_signed(origin)?;
			ensure!(T::Crew::is_member(&challenger), Error::<T>::NotMember);
			ensure!(T::Crew::is_member(&opponent), Error::<T>::NotMember);
			ensure!(challenger != opponent, Error::<T>::SelfDuel);
			ensure!(!stake.is_zero(), Error::<T>::ZeroStake);

			T::Currency::hold(&HoldReason::DuelStake.into(), &challenger, stake)?;

			let id = NextDuelId::<T>::mutate(|n| {
				let id = *n;
				*n = n.saturating_add(1);
				id
			});
			let deadline =
				frame_system::Pallet::<T>::block_number().saturating_add(T::PhaseTimeout::get());
			Duels::<T>::insert(
				id,
				Duel {
					challenger: challenger.clone(),
					opponent: opponent.clone(),
					stake,
					game,
					phase: Phase::AwaitingAccept,
					commits: [None, None],
					reveals: [None, None],
					deadline,
				},
			);
			Self::deposit_event(Event::Challenged { id, challenger, opponent, game, stake });
			Ok(())
		}

		/// Accept a challenge; your matching stake goes on hold.
		#[pallet::call_index(1)]
		#[pallet::weight(Weight::from_parts(40_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(2, 2)))]
		pub fn accept(origin: OriginFor<T>, id: u64) -> DispatchResult {
			let who = ensure_signed(origin)?;
			Duels::<T>::try_mutate(id, |maybe| -> DispatchResult {
				let duel = maybe.as_mut().ok_or(Error::<T>::NoDuel)?;
				ensure!(duel.phase == Phase::AwaitingAccept, Error::<T>::WrongPhase);
				ensure!(duel.opponent == who, Error::<T>::NotYourDuel);

				T::Currency::hold(&HoldReason::DuelStake.into(), &who, duel.stake)?;
				duel.phase = Phase::Committing;
				duel.deadline = frame_system::Pallet::<T>::block_number()
					.saturating_add(T::PhaseTimeout::get());
				Ok(())
			})?;
			Self::deposit_event(Event::Accepted { id });
			Ok(())
		}

		/// Cancel your own unaccepted challenge and get the stake back.
		#[pallet::call_index(2)]
		#[pallet::weight(Weight::from_parts(40_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(2, 2)))]
		pub fn cancel(origin: OriginFor<T>, id: u64) -> DispatchResult {
			let who = ensure_signed(origin)?;
			let duel = Duels::<T>::get(id).ok_or(Error::<T>::NoDuel)?;
			ensure!(duel.phase == Phase::AwaitingAccept, Error::<T>::WrongPhase);
			ensure!(duel.challenger == who, Error::<T>::NotYourDuel);

			T::Currency::release(&HoldReason::DuelStake.into(), &who, duel.stake, Precision::Exact)?;
			Duels::<T>::remove(id);
			Self::deposit_event(Event::Cancelled { id });
			Ok(())
		}

		/// Commit your move: `blake2_256(SCALE(duel_id, who, move, salt))`.
		#[pallet::call_index(3)]
		#[pallet::weight(Weight::from_parts(30_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(2, 1)))]
		pub fn commit(origin: OriginFor<T>, id: u64, commitment: [u8; 32]) -> DispatchResult {
			let who = ensure_signed(origin)?;
			Duels::<T>::try_mutate(id, |maybe| -> DispatchResult {
				let duel = maybe.as_mut().ok_or(Error::<T>::NoDuel)?;
				ensure!(duel.phase == Phase::Committing, Error::<T>::WrongPhase);
				let idx = Self::party_index(duel, &who)?;
				ensure!(duel.commits[idx].is_none(), Error::<T>::AlreadyCommitted);

				duel.commits[idx] = Some(commitment);
				if duel.commits.iter().all(Option::is_some) {
					duel.phase = Phase::Revealing;
					duel.deadline = frame_system::Pallet::<T>::block_number()
						.saturating_add(T::PhaseTimeout::get());
				}
				Ok(())
			})?;
			Self::deposit_event(Event::Committed { id, who });
			Ok(())
		}

		/// Reveal your move and salt. When both reveal, the duel settles.
		#[pallet::call_index(4)]
		#[pallet::weight(Weight::from_parts(60_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(3, 4)))]
		pub fn reveal(origin: OriginFor<T>, id: u64, mv: u8, salt: [u8; 32]) -> DispatchResult {
			let who = ensure_signed(origin)?;
			let mut settled: Option<Option<T::AccountId>> = None;
			Duels::<T>::try_mutate_exists(id, |maybe| -> DispatchResult {
				let duel = maybe.as_mut().ok_or(Error::<T>::NoDuel)?;
				ensure!(duel.phase == Phase::Revealing, Error::<T>::WrongPhase);
				let idx = Self::party_index(duel, &who)?;
				ensure!(duel.reveals[idx].is_none(), Error::<T>::AlreadyRevealed);
				ensure!(mv <= duel.game.max_move(), Error::<T>::BadMove);

				let expected = duel.commits[idx].expect("phase is Revealing, all commits set; qed");
				let actual = blake2_256(&(id, &who, mv, salt).encode());
				ensure!(actual == expected, Error::<T>::CommitMismatch);

				duel.reveals[idx] = Some(mv);

				if let [Some(c_mv), Some(o_mv)] = duel.reveals {
					let winner = Self::decide(duel.game, c_mv, o_mv).map(|i| {
						if i == 0 {
							duel.challenger.clone()
						} else {
							duel.opponent.clone()
						}
					});
					Self::settle(duel, winner.clone())?;
					settled = Some(winner);
					*maybe = None;
				}
				Ok(())
			})?;
			Self::deposit_event(Event::Revealed { id, who, mv });
			if let Some(winner) = settled {
				Self::deposit_event(Event::Settled { id, winner });
			}
			Ok(())
		}

		/// Enforce a deadline. Whoever stalled the duel forfeits.
		#[pallet::call_index(5)]
		#[pallet::weight(Weight::from_parts(60_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(3, 4)))]
		pub fn claim_timeout(origin: OriginFor<T>, id: u64) -> DispatchResult {
			ensure_signed(origin)?;
			let duel = Duels::<T>::get(id).ok_or(Error::<T>::NoDuel)?;
			ensure!(
				frame_system::Pallet::<T>::block_number() > duel.deadline,
				Error::<T>::NotTimedOut
			);

			let reason = HoldReason::DuelStake.into();
			let forfeited_by = match duel.phase {
				Phase::AwaitingAccept => {
					// Nobody at fault; challenge expired. Refund challenger.
					T::Currency::release(&reason, &duel.challenger, duel.stake, Precision::Exact)?;
					None
				},
				Phase::Committing | Phase::Revealing => {
					let done: [bool; 2] = match duel.phase {
						Phase::Committing => [duel.commits[0].is_some(), duel.commits[1].is_some()],
						_ => [duel.reveals[0].is_some(), duel.reveals[1].is_some()],
					};
					match done {
						[true, false] => Some(Self::forfeit(&duel, 1)?),
						[false, true] => Some(Self::forfeit(&duel, 0)?),
						_ => {
							// Both stalled (or a committing stand-off): refund both, no points.
							T::Currency::release(
								&reason,
								&duel.challenger,
								duel.stake,
								Precision::Exact,
							)?;
							T::Currency::release(
								&reason,
								&duel.opponent,
								duel.stake,
								Precision::Exact,
							)?;
							None
						},
					}
				},
			};
			Duels::<T>::remove(id);
			Self::deposit_event(Event::TimedOut { id, forfeited_by });
			Ok(())
		}
	}

	impl<T: Config> Pallet<T> {
		fn party_index(duel: &Duel<T>, who: &T::AccountId) -> Result<usize, Error<T>> {
			if &duel.challenger == who {
				Ok(0)
			} else if &duel.opponent == who {
				Ok(1)
			} else {
				Err(Error::<T>::NotYourDuel)
			}
		}

		/// 0 = challenger wins, 1 = opponent wins, None = tie.
		fn decide(game: Game, c_mv: u8, o_mv: u8) -> Option<usize> {
			match game {
				Game::RockPaperScissors => {
					if c_mv == o_mv {
						None
					} else if (c_mv + 1) % 3 == o_mv {
						// o beats c (paper beats rock, etc.)
						Some(1)
					} else {
						Some(0)
					}
				},
				// Challenger calls the flip: match → challenger, differ → opponent.
				Game::CoinFlip => Some(if c_mv == o_mv { 0 } else { 1 }),
			}
		}

		fn settle(duel: &Duel<T>, winner: Option<T::AccountId>) -> DispatchResult {
			let reason = HoldReason::DuelStake.into();
			match winner {
				Some(ref w) => {
					let loser = if *w == duel.challenger {
						&duel.opponent
					} else {
						&duel.challenger
					};
					T::Currency::release(&reason, w, duel.stake, Precision::Exact)?;
					T::Currency::transfer_on_hold(
						&reason,
						loser,
						w,
						duel.stake,
						Precision::Exact,
						tokens::Restriction::Free,
						Fortitude::Polite,
					)?;
					T::Scoreboard::award(w, T::WinPoints::get(), PointsReason::DuelWon);
					T::Chronicle::record(GameResult {
						kind: GameKind::Duel,
						winner: w.clone(),
						loser: Some(loser.clone()),
						amount: duel.stake.saturated_into(),
					});
				},
				None => {
					T::Currency::release(&reason, &duel.challenger, duel.stake, Precision::Exact)?;
					T::Currency::release(&reason, &duel.opponent, duel.stake, Precision::Exact)?;
				},
			}
			Ok(())
		}

		fn forfeit(duel: &Duel<T>, staller: usize) -> Result<T::AccountId, DispatchError> {
			let (staller_acc, claimant) = if staller == 0 {
				(&duel.challenger, &duel.opponent)
			} else {
				(&duel.opponent, &duel.challenger)
			};
			let reason = HoldReason::DuelStake.into();
			T::Currency::release(&reason, claimant, duel.stake, Precision::Exact)?;
			T::Currency::transfer_on_hold(
				&reason,
				staller_acc,
				claimant,
				duel.stake,
				Precision::Exact,
				tokens::Restriction::Free,
				Fortitude::Polite,
			)?;
			T::Scoreboard::award(claimant, T::WinPoints::get(), PointsReason::DuelWon);
			T::Chronicle::record(GameResult {
				kind: GameKind::DuelForfeit,
				winner: claimant.clone(),
				loser: Some(staller_acc.clone()),
				amount: duel.stake.saturated_into(),
			});
			Ok(staller_acc.clone())
		}
	}
}
