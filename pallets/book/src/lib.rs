//! # The Book
//!
//! Parimutuel betting on real-world events — Counter-Strike matches, election
//! nights, whether it rains on the barbecue. No odds-maker: everyone's stake
//! goes into the pool for their pick, and when the oracle calls it, the losing
//! pools are split among the winners pro-rata. The house takes nothing.
//!
//! - Any crew member opens a market: a title, 2–4 outcomes, a betting cutoff.
//! - Stakes are held on the bettor's account until settlement. You can add to
//!   your stake but never switch sides — loyalty is legible on-chain.
//! - The oracle (the crew's bot account, or root) settles after the cutoff:
//!   winners get their stake back plus their share of the losers' pool, and
//!   score points. If nobody backed the winner, everyone is refunded.
//! - Cancelled match? `void` refunds everyone.
//!
//! Settlement routes losers' held stakes through a pallet escrow account, so
//! payouts are O(bets), not O(winners × losers).

#![cfg_attr(not(feature = "std"), no_std)]

extern crate alloc;

pub use pallet::*;

#[cfg(test)]
mod tests;

#[frame::pallet]
pub mod pallet {
	use arena_common::{AwardPoints, CrewInterface, GameKind, GameResult, PointsReason, RecordResult};
	use frame::prelude::{
		fungible::{Mutate as _, MutateHold as _},
		*,
	};

	pub type BalanceOf<T> =
		<<T as Config>::Currency as fungible::Inspect<<T as frame_system::Config>::AccountId>>::Balance;

	#[pallet::config]
	pub trait Config: frame_system::Config {
		#[allow(deprecated)]
		type RuntimeEvent: From<Event<Self>> + IsType<<Self as frame_system::Config>::RuntimeEvent>;

		/// The native currency. Stakes are held; settlement moves them.
		type Currency: fungible::Inspect<Self::AccountId>
			+ fungible::Mutate<Self::AccountId>
			+ fungible::MutateHold<Self::AccountId, Reason = Self::RuntimeHoldReason>;

		/// Overarching hold reason.
		type RuntimeHoldReason: From<HoldReason>;

		/// Membership check.
		type Crew: CrewInterface<Self::AccountId>;

		/// Points sink.
		type Scoreboard: AwardPoints<Self::AccountId>;

		/// History sink.
		type Chronicle: RecordResult<Self::AccountId>;

		/// Escrow account derivation.
		#[pallet::constant]
		type PalletId: Get<PalletId>;

		/// Maximum market title length in bytes.
		#[pallet::constant]
		type MaxTitleLen: Get<u32>;

		/// Maximum outcome label length in bytes.
		#[pallet::constant]
		type MaxOutcomeLen: Get<u32>;

		/// Maximum number of outcomes per market (≥ 2).
		#[pallet::constant]
		type MaxOutcomes: Get<u32>;

		/// Points for calling a match right.
		#[pallet::constant]
		type WinPoints: Get<u32>;
	}

	#[pallet::pallet]
	pub struct Pallet<T>(_);

	#[pallet::composite_enum]
	pub enum HoldReason {
		/// Funds staked on an open market.
		MatchStake,
	}

	pub type Title<T> = BoundedVec<u8, <T as Config>::MaxTitleLen>;
	pub type OutcomeLabel<T> = BoundedVec<u8, <T as Config>::MaxOutcomeLen>;
	pub type Outcomes<T> = BoundedVec<OutcomeLabel<T>, <T as Config>::MaxOutcomes>;
	pub type Pools<T> = BoundedVec<BalanceOf<T>, <T as Config>::MaxOutcomes>;

	#[derive(
		Clone, Copy, PartialEq, Eq, Debug, Encode, Decode, DecodeWithMemTracking, TypeInfo,
		MaxEncodedLen,
	)]
	pub enum MarketState {
		/// Taking bets until `closes_at`, then awaiting the oracle.
		Open,
		/// Called. Winners were paid.
		Settled { winner: u8 },
		/// Cancelled; everyone was refunded.
		Voided,
	}

	#[derive(
		Encode, Decode, DecodeWithMemTracking, MaxEncodedLen, TypeInfo, CloneNoBound,
		PartialEqNoBound, DebugNoBound,
	)]
	#[scale_info(skip_type_params(T))]
	pub struct Market<T: Config> {
		pub creator: T::AccountId,
		pub title: Title<T>,
		pub outcomes: Outcomes<T>,
		/// Stake totals per outcome, same indexing as `outcomes`.
		pub pools: Pools<T>,
		pub closes_at: BlockNumberFor<T>,
		pub state: MarketState,
	}

	#[derive(
		Clone, Copy, PartialEq, Eq, Debug, Encode, Decode, DecodeWithMemTracking, TypeInfo,
		MaxEncodedLen,
	)]
	pub struct Bet<Balance> {
		pub outcome: u8,
		pub stake: Balance,
	}

	#[pallet::storage]
	pub type NextMarketId<T: Config> = StorageValue<_, u64, ValueQuery>;

	#[pallet::storage]
	pub type Markets<T: Config> = StorageMap<_, Blake2_128Concat, u64, Market<T>>;

	/// (market, bettor) → bet. Cleared at settlement/void.
	#[pallet::storage]
	pub type Bets<T: Config> =
		StorageDoubleMap<_, Blake2_128Concat, u64, Blake2_128Concat, T::AccountId, Bet<BalanceOf<T>>>;

	/// The oracle account (the crew's bot). Root can always settle too.
	#[pallet::storage]
	pub type Oracle<T: Config> = StorageValue<_, T::AccountId, OptionQuery>;

	#[pallet::genesis_config]
	#[derive(DefaultNoBound)]
	pub struct GenesisConfig<T: Config> {
		pub oracle: Option<T::AccountId>,
	}

	#[pallet::genesis_build]
	impl<T: Config> BuildGenesisConfig for GenesisConfig<T> {
		fn build(&self) {
			if let Some(oracle) = &self.oracle {
				Oracle::<T>::put(oracle);
			}
		}
	}

	#[pallet::event]
	#[pallet::generate_deposit(pub(super) fn deposit_event)]
	pub enum Event<T: Config> {
		MarketCreated {
			id: u64,
			creator: T::AccountId,
			title: Title<T>,
			closes_at: BlockNumberFor<T>,
		},
		BetPlaced { id: u64, who: T::AccountId, outcome: u8, stake: BalanceOf<T> },
		/// The oracle called it. `paid_out` is the losers' pool that moved.
		MarketSettled { id: u64, winner: u8, paid_out: BalanceOf<T>, winners: u32 },
		/// A winner's cut, for the receipts.
		Paid { id: u64, who: T::AccountId, amount: BalanceOf<T> },
		/// Nobody backed the winner (or market voided): stakes returned.
		Refunded { id: u64 },
		MarketVoided { id: u64 },
		OracleSet { who: T::AccountId },
	}

	#[pallet::error]
	pub enum Error<T> {
		NotMember,
		NoMarket,
		/// Need at least two outcomes.
		TooFewOutcomes,
		/// Cutoff must be in the future.
		CutoffPassed,
		/// Betting on this market has closed.
		BettingClosed,
		/// Betting is still open; the oracle waits for the cutoff.
		BettingStillOpen,
		/// Market already settled or voided.
		NotOpen,
		/// No such outcome.
		BadOutcome,
		/// You already backed a different outcome. No side-switching.
		WrongSide,
		/// Stake must be positive.
		ZeroStake,
		/// Only the oracle (or root) settles.
		NotOracle,
		/// Outcome label or title is empty.
		Empty,
	}

	#[pallet::call]
	impl<T: Config> Pallet<T> {
		/// Open a market. Member only.
		#[pallet::call_index(0)]
		#[pallet::weight(Weight::from_parts(50_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(3, 2)))]
		pub fn create_market(
			origin: OriginFor<T>,
			title: Title<T>,
			outcomes: Outcomes<T>,
			closes_at: BlockNumberFor<T>,
		) -> DispatchResult {
			let creator = ensure_signed(origin)?;
			ensure!(T::Crew::is_member(&creator), Error::<T>::NotMember);
			ensure!(!title.is_empty(), Error::<T>::Empty);
			ensure!(outcomes.len() >= 2, Error::<T>::TooFewOutcomes);
			ensure!(outcomes.iter().all(|o| !o.is_empty()), Error::<T>::Empty);
			ensure!(
				closes_at > frame_system::Pallet::<T>::block_number(),
				Error::<T>::CutoffPassed
			);

			let pools: Pools<T> = alloc::vec![BalanceOf::<T>::zero(); outcomes.len()]
				.try_into()
				.expect("pools.len() == outcomes.len() <= MaxOutcomes; qed");
			let id = NextMarketId::<T>::mutate(|n| {
				let id = *n;
				*n = n.saturating_add(1);
				id
			});
			Markets::<T>::insert(
				id,
				Market {
					creator: creator.clone(),
					title: title.clone(),
					outcomes,
					pools,
					closes_at,
					state: MarketState::Open,
				},
			);
			Self::deposit_event(Event::MarketCreated { id, creator, title, closes_at });
			Ok(())
		}

		/// Back an outcome. Adding to an existing stake is fine; switching sides is not.
		#[pallet::call_index(1)]
		#[pallet::weight(Weight::from_parts(50_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(4, 3)))]
		pub fn place_bet(
			origin: OriginFor<T>,
			id: u64,
			outcome: u8,
			stake: BalanceOf<T>,
		) -> DispatchResult {
			let who = ensure_signed(origin)?;
			ensure!(T::Crew::is_member(&who), Error::<T>::NotMember);
			ensure!(!stake.is_zero(), Error::<T>::ZeroStake);

			Markets::<T>::try_mutate(id, |maybe| -> DispatchResult {
				let market = maybe.as_mut().ok_or(Error::<T>::NoMarket)?;
				ensure!(market.state == MarketState::Open, Error::<T>::NotOpen);
				ensure!(
					frame_system::Pallet::<T>::block_number() < market.closes_at,
					Error::<T>::BettingClosed
				);
				let idx = outcome as usize;
				ensure!(idx < market.outcomes.len(), Error::<T>::BadOutcome);

				T::Currency::hold(&HoldReason::MatchStake.into(), &who, stake)?;
				Bets::<T>::try_mutate(id, &who, |maybe_bet| -> DispatchResult {
					match maybe_bet {
						Some(bet) => {
							ensure!(bet.outcome == outcome, Error::<T>::WrongSide);
							bet.stake = bet.stake.saturating_add(stake);
						},
						None => *maybe_bet = Some(Bet { outcome, stake }),
					}
					Ok(())
				})?;
				market.pools[idx] = market.pools[idx].saturating_add(stake);
				Ok(())
			})?;
			Self::deposit_event(Event::BetPlaced { id, who, outcome, stake });
			Ok(())
		}

		/// Call the result. Oracle or root, after the cutoff.
		#[pallet::call_index(2)]
		#[pallet::weight(Weight::from_parts(200_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(40, 40)))]
		pub fn settle(origin: OriginFor<T>, id: u64, winner: u8) -> DispatchResult {
			Self::ensure_oracle(origin)?;
			let mut market = Markets::<T>::get(id).ok_or(Error::<T>::NoMarket)?;
			ensure!(market.state == MarketState::Open, Error::<T>::NotOpen);
			ensure!(
				frame_system::Pallet::<T>::block_number() >= market.closes_at,
				Error::<T>::BettingStillOpen
			);
			let widx = winner as usize;
			ensure!(widx < market.outcomes.len(), Error::<T>::BadOutcome);

			let winning_pool = market.pools[widx];
			let total: BalanceOf<T> =
				market.pools.iter().fold(BalanceOf::<T>::zero(), |a, p| a.saturating_add(*p));
			let losing_pool = total.saturating_sub(winning_pool);
			let reason = HoldReason::MatchStake.into();

			if winning_pool.is_zero() {
				// Nobody called it. Money back, no glory.
				Bets::<T>::drain_prefix(id).try_for_each(|(who, bet)| -> DispatchResult {
					T::Currency::release(&reason, &who, bet.stake, Precision::Exact)?;
					Ok(())
				})?;
				Self::deposit_event(Event::Refunded { id });
			} else {
				// Pass 1: losers' stakes → escrow; winners' holds released.
				let escrow = Self::escrow_account();
				let mut winners: u32 = 0;
				let bets: alloc::vec::Vec<_> = Bets::<T>::drain_prefix(id).collect();
				for (who, bet) in &bets {
					if bet.outcome == winner {
						T::Currency::release(&reason, who, bet.stake, Precision::Exact)?;
						winners = winners.saturating_add(1);
					} else {
						T::Currency::transfer_on_hold(
							&reason,
							who,
							&escrow,
							bet.stake,
							Precision::Exact,
							tokens::Restriction::Free,
							Fortitude::Polite,
						)?;
					}
				}
				// Pass 2: split the losers' pool pro-rata. Rounding dust stays
				// in escrow and rolls into future settlements.
				for (who, bet) in &bets {
					if bet.outcome != winner {
						continue;
					}
					let cut = Self::pro_rata(losing_pool, bet.stake, winning_pool);
					if !cut.is_zero() {
						T::Currency::transfer(&escrow, who, cut, Preservation::Expendable)?;
						Self::deposit_event(Event::Paid { id, who: who.clone(), amount: cut });
					}
					T::Scoreboard::award(who, T::WinPoints::get(), PointsReason::MatchWon);
					T::Chronicle::record(GameResult {
						kind: GameKind::Bet,
						winner: who.clone(),
						loser: None,
						amount: cut.saturated_into(),
					});
				}
				Self::deposit_event(Event::MarketSettled {
					id,
					winner,
					paid_out: losing_pool,
					winners,
				});
			}

			market.state = if winning_pool.is_zero() {
				MarketState::Voided
			} else {
				MarketState::Settled { winner }
			};
			Markets::<T>::insert(id, market);
			Ok(())
		}

		/// Cancel a market and refund all stakes. Oracle or root, any time.
		#[pallet::call_index(3)]
		#[pallet::weight(Weight::from_parts(150_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(40, 40)))]
		pub fn void(origin: OriginFor<T>, id: u64) -> DispatchResult {
			Self::ensure_oracle(origin)?;
			let mut market = Markets::<T>::get(id).ok_or(Error::<T>::NoMarket)?;
			ensure!(market.state == MarketState::Open, Error::<T>::NotOpen);

			let reason = HoldReason::MatchStake.into();
			Bets::<T>::drain_prefix(id).try_for_each(|(who, bet)| -> DispatchResult {
				T::Currency::release(&reason, &who, bet.stake, Precision::Exact)?;
				Ok(())
			})?;
			market.state = MarketState::Voided;
			Markets::<T>::insert(id, market);
			Self::deposit_event(Event::Refunded { id });
			Self::deposit_event(Event::MarketVoided { id });
			Ok(())
		}

		/// Point the book at a new oracle account. Root only.
		#[pallet::call_index(4)]
		#[pallet::weight(Weight::from_parts(20_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(0, 1)))]
		pub fn set_oracle(origin: OriginFor<T>, who: T::AccountId) -> DispatchResult {
			ensure_root(origin)?;
			Oracle::<T>::put(&who);
			Self::deposit_event(Event::OracleSet { who });
			Ok(())
		}
	}

	impl<T: Config> Pallet<T> {
		fn ensure_oracle(origin: OriginFor<T>) -> DispatchResult {
			match ensure_signed_or_root(origin)? {
				None => Ok(()),
				Some(who) if Oracle::<T>::get().as_ref() == Some(&who) => Ok(()),
				Some(_) => Err(Error::<T>::NotOracle.into()),
			}
		}

		pub fn escrow_account() -> T::AccountId {
			T::PalletId::get().into_account_truncating()
		}

		/// floor(losing_pool * stake / winning_pool), widened to avoid overflow.
		fn pro_rata(
			losing_pool: BalanceOf<T>,
			stake: BalanceOf<T>,
			winning_pool: BalanceOf<T>,
		) -> BalanceOf<T> {
			let lp: u128 = losing_pool.saturated_into();
			let st: u128 = stake.saturated_into();
			let wp: u128 = winning_pool.saturated_into();
			if wp == 0 {
				return BalanceOf::<T>::zero();
			}
			// stake, losing_pool ≤ total issuance (u128); use widening mul via u256-free path:
			// split to avoid overflow: (lp / wp) * st + ((lp % wp) * st) / wp — st*(lp%wp) can
			// still overflow u128 in theory, but stakes are ≪ 2^64 in practice on this chain.
			let whole = lp / wp;
			let rem = lp % wp;
			whole
				.saturating_mul(st)
				.saturating_add(rem.saturating_mul(st) / wp)
				.saturated_into()
		}
	}
}
