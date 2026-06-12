//! # Dares
//!
//! Put BRAGGOT where your mouth is:
//!
//! 1. `create` — post a dare with a bounty (held).
//! 2. `accept` — a member takes it on; a proof deadline starts ticking.
//! 3. `submit_proof` — text, a link, or a Bulletin CID of photographic evidence.
//! 4. `confirm` — creator pays out: daredevil gets the bounty plus points.
//!    `reject` — opens a crew vote instead.
//! 5. Disputes: every member votes once inside the window, then anyone calls
//!    `resolve`. Strict majority for the daredevil pays out; otherwise the
//!    bounty refunds (and history remembers the creator was a coward).
//!
//! Unaccepted dares can be cancelled; accepted dares whose deadline passes
//! without proof revert to open (the daredevil chickened out, on the record).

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

		/// The native currency. Bounties are placed on hold.
		type Currency: fungible::Inspect<Self::AccountId>
			+ fungible::Mutate<Self::AccountId>
			+ fungible::MutateHold<Self::AccountId, Reason = Self::RuntimeHoldReason>;

		/// Overarching hold reason.
		type RuntimeHoldReason: From<HoldReason>;

		/// Membership check (and member count for vote quorums).
		type Crew: CrewInterface<Self::AccountId>;

		/// Points sink.
		type Scoreboard: AwardPoints<Self::AccountId>;

		/// History sink.
		type Chronicle: RecordResult<Self::AccountId>;

		/// Maximum dare description length.
		#[pallet::constant]
		type MaxDareLen: Get<u32>;

		/// Maximum proof length (text, URL, or Bulletin CID).
		#[pallet::constant]
		type MaxProofLen: Get<u32>;

		/// Blocks the daredevil has to deliver proof after accepting.
		#[pallet::constant]
		type ProofTimeout: Get<BlockNumberFor<Self>>;

		/// Blocks the crew has to vote on a dispute.
		#[pallet::constant]
		type VoteWindow: Get<BlockNumberFor<Self>>;

		/// Points for a completed dare.
		#[pallet::constant]
		type DarePoints: Get<u32>;
	}

	#[pallet::pallet]
	pub struct Pallet<T>(_);

	#[pallet::composite_enum]
	pub enum HoldReason {
		/// Funds held as a dare bounty.
		DareBounty,
	}

	pub type DareText<T> = BoundedVec<u8, <T as Config>::MaxDareLen>;
	pub type ProofText<T> = BoundedVec<u8, <T as Config>::MaxProofLen>;

	#[derive(
		Clone, PartialEq, Eq, Debug, Encode, Decode, DecodeWithMemTracking, TypeInfo, MaxEncodedLen,
	)]
	pub enum DareState<AccountId, BlockNumber> {
		/// Waiting for a brave soul.
		Open,
		/// Accepted; proof due by the block number.
		Accepted { daredevil: AccountId, proof_due: BlockNumber },
		/// Proof submitted; waiting for the creator's verdict.
		Proven { daredevil: AccountId },
		/// Creator rejected; crew votes until the block number.
		Disputed { daredevil: AccountId, votes_until: BlockNumber, ayes: u32, nays: u32 },
	}

	#[derive(
		Encode, Decode, DecodeWithMemTracking, MaxEncodedLen, TypeInfo, CloneNoBound,
		PartialEqNoBound, DebugNoBound,
	)]
	#[scale_info(skip_type_params(T))]
	pub struct Dare<T: Config> {
		pub creator: T::AccountId,
		pub text: DareText<T>,
		pub bounty: BalanceOf<T>,
		pub state: DareState<T::AccountId, BlockNumberFor<T>>,
		pub proof: Option<ProofText<T>>,
	}

	#[pallet::storage]
	pub type NextDareId<T: Config> = StorageValue<_, u64, ValueQuery>;

	#[pallet::storage]
	pub type Dares<T: Config> = StorageMap<_, Blake2_128Concat, u64, Dare<T>>;

	/// (dare, voter) → vote. Cleared when the dispute resolves.
	#[pallet::storage]
	pub type DisputeVotes<T: Config> =
		StorageDoubleMap<_, Blake2_128Concat, u64, Blake2_128Concat, T::AccountId, bool>;

	#[pallet::event]
	#[pallet::generate_deposit(pub(super) fn deposit_event)]
	pub enum Event<T: Config> {
		Created { id: u64, creator: T::AccountId, text: DareText<T>, bounty: BalanceOf<T> },
		Accepted { id: u64, daredevil: T::AccountId },
		ProofSubmitted { id: u64, proof: ProofText<T> },
		/// Paid out to the daredevil.
		Completed { id: u64, daredevil: T::AccountId },
		/// Creator rejected the proof; the crew decides.
		Disputed { id: u64 },
		Voted { id: u64, voter: T::AccountId, aye: bool },
		/// Dispute resolved. `paid` tells whether the daredevil won.
		Resolved { id: u64, paid: bool, ayes: u32, nays: u32 },
		/// Unaccepted dare cancelled, bounty refunded.
		Cancelled { id: u64 },
		/// Proof deadline missed; dare is open again. Shame.
		ChickenedOut { id: u64, daredevil: T::AccountId },
	}

	#[pallet::error]
	pub enum Error<T> {
		NotMember,
		NoDare,
		/// Action doesn't match the dare's state.
		WrongState,
		/// Only the creator may do this.
		NotCreator,
		/// The creator can't accept their own dare.
		OwnDare,
		/// Bounty must be positive.
		ZeroBounty,
		/// Dare text is empty.
		Empty,
		/// Parties to the dare can't vote on its dispute.
		Conflicted,
		AlreadyVoted,
		/// The vote window hasn't closed yet.
		VotingStillOpen,
		/// The deadline hasn't passed.
		NotTimedOut,
	}

	#[pallet::call]
	impl<T: Config> Pallet<T> {
		/// Post a dare with a bounty.
		#[pallet::call_index(0)]
		#[pallet::weight(Weight::from_parts(50_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(3, 3)))]
		pub fn create(origin: OriginFor<T>, text: DareText<T>, bounty: BalanceOf<T>) -> DispatchResult {
			let creator = ensure_signed(origin)?;
			ensure!(T::Crew::is_member(&creator), Error::<T>::NotMember);
			ensure!(!text.is_empty(), Error::<T>::Empty);
			ensure!(!bounty.is_zero(), Error::<T>::ZeroBounty);

			T::Currency::hold(&HoldReason::DareBounty.into(), &creator, bounty)?;

			let id = NextDareId::<T>::mutate(|n| {
				let id = *n;
				*n = n.saturating_add(1);
				id
			});
			Dares::<T>::insert(
				id,
				Dare {
					creator: creator.clone(),
					text: text.clone(),
					bounty,
					state: DareState::Open,
					proof: None,
				},
			);
			Self::deposit_event(Event::Created { id, creator, text, bounty });
			Ok(())
		}

		/// Take on an open dare. The proof clock starts now.
		#[pallet::call_index(1)]
		#[pallet::weight(Weight::from_parts(30_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(3, 1)))]
		pub fn accept(origin: OriginFor<T>, id: u64) -> DispatchResult {
			let daredevil = ensure_signed(origin)?;
			ensure!(T::Crew::is_member(&daredevil), Error::<T>::NotMember);
			Dares::<T>::try_mutate(id, |maybe| -> DispatchResult {
				let dare = maybe.as_mut().ok_or(Error::<T>::NoDare)?;
				ensure!(dare.state == DareState::Open, Error::<T>::WrongState);
				ensure!(dare.creator != daredevil, Error::<T>::OwnDare);

				dare.state = DareState::Accepted {
					daredevil: daredevil.clone(),
					proof_due: frame_system::Pallet::<T>::block_number()
						.saturating_add(T::ProofTimeout::get()),
				};
				Ok(())
			})?;
			Self::deposit_event(Event::Accepted { id, daredevil });
			Ok(())
		}

		/// Deliver the evidence: text, a link, or a Bulletin CID.
		#[pallet::call_index(2)]
		#[pallet::weight(Weight::from_parts(30_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(2, 1)))]
		pub fn submit_proof(origin: OriginFor<T>, id: u64, proof: ProofText<T>) -> DispatchResult {
			let who = ensure_signed(origin)?;
			Dares::<T>::try_mutate(id, |maybe| -> DispatchResult {
				let dare = maybe.as_mut().ok_or(Error::<T>::NoDare)?;
				match &dare.state {
					DareState::Accepted { daredevil, .. } if *daredevil == who => {
						dare.state = DareState::Proven { daredevil: who.clone() };
						dare.proof = Some(proof.clone());
						Ok(())
					},
					DareState::Accepted { .. } => Err(Error::<T>::NotCreator.into()),
					_ => Err(Error::<T>::WrongState.into()),
				}
			})?;
			Self::deposit_event(Event::ProofSubmitted { id, proof });
			Ok(())
		}

		/// Creator signs off: pay the daredevil.
		#[pallet::call_index(3)]
		#[pallet::weight(Weight::from_parts(60_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(3, 4)))]
		pub fn confirm(origin: OriginFor<T>, id: u64) -> DispatchResult {
			let who = ensure_signed(origin)?;
			let dare = Dares::<T>::get(id).ok_or(Error::<T>::NoDare)?;
			ensure!(dare.creator == who, Error::<T>::NotCreator);
			let daredevil = match dare.state {
				DareState::Proven { ref daredevil } => daredevil.clone(),
				_ => return Err(Error::<T>::WrongState.into()),
			};

			Self::payout(&dare, &daredevil)?;
			Dares::<T>::remove(id);
			Self::deposit_event(Event::Completed { id, daredevil });
			Ok(())
		}

		/// Creator rejects the proof; the crew votes.
		#[pallet::call_index(4)]
		#[pallet::weight(Weight::from_parts(30_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(2, 1)))]
		pub fn reject(origin: OriginFor<T>, id: u64) -> DispatchResult {
			let who = ensure_signed(origin)?;
			Dares::<T>::try_mutate(id, |maybe| -> DispatchResult {
				let dare = maybe.as_mut().ok_or(Error::<T>::NoDare)?;
				ensure!(dare.creator == who, Error::<T>::NotCreator);
				let daredevil = match dare.state {
					DareState::Proven { ref daredevil } => daredevil.clone(),
					_ => return Err(Error::<T>::WrongState.into()),
				};
				dare.state = DareState::Disputed {
					daredevil,
					votes_until: frame_system::Pallet::<T>::block_number()
						.saturating_add(T::VoteWindow::get()),
					ayes: 0,
					nays: 0,
				};
				Ok(())
			})?;
			Self::deposit_event(Event::Disputed { id });
			Ok(())
		}

		/// Vote on a disputed dare. Aye = the daredevil delivered.
		#[pallet::call_index(5)]
		#[pallet::weight(Weight::from_parts(30_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(3, 2)))]
		pub fn vote(origin: OriginFor<T>, id: u64, aye: bool) -> DispatchResult {
			let voter = ensure_signed(origin)?;
			ensure!(T::Crew::is_member(&voter), Error::<T>::NotMember);
			Dares::<T>::try_mutate(id, |maybe| -> DispatchResult {
				let dare = maybe.as_mut().ok_or(Error::<T>::NoDare)?;
				match &mut dare.state {
					DareState::Disputed { daredevil, votes_until, ayes, nays } => {
						ensure!(
							frame_system::Pallet::<T>::block_number() <= *votes_until,
							Error::<T>::WrongState
						);
						ensure!(
							voter != dare.creator && voter != *daredevil,
							Error::<T>::Conflicted
						);
						ensure!(!DisputeVotes::<T>::contains_key(id, &voter), Error::<T>::AlreadyVoted);
						DisputeVotes::<T>::insert(id, &voter, aye);
						if aye {
							*ayes = ayes.saturating_add(1);
						} else {
							*nays = nays.saturating_add(1);
						}
						Ok(())
					},
					_ => Err(Error::<T>::WrongState.into()),
				}
			})?;
			Self::deposit_event(Event::Voted { id, voter, aye });
			Ok(())
		}

		/// Close a dispute after the window: strict majority of ayes pays out.
		#[pallet::call_index(6)]
		#[pallet::weight(Weight::from_parts(80_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(3, 5)))]
		pub fn resolve(origin: OriginFor<T>, id: u64) -> DispatchResult {
			ensure_signed(origin)?;
			let dare = Dares::<T>::get(id).ok_or(Error::<T>::NoDare)?;
			let (daredevil, votes_until, ayes, nays) = match dare.state {
				DareState::Disputed { ref daredevil, votes_until, ayes, nays } =>
					(daredevil.clone(), votes_until, ayes, nays),
				_ => return Err(Error::<T>::WrongState.into()),
			};
			ensure!(
				frame_system::Pallet::<T>::block_number() > votes_until,
				Error::<T>::VotingStillOpen
			);

			let paid = ayes > nays;
			if paid {
				Self::payout(&dare, &daredevil)?;
			} else {
				T::Currency::release(
					&HoldReason::DareBounty.into(),
					&dare.creator,
					dare.bounty,
					Precision::Exact,
				)?;
			}
			Dares::<T>::remove(id);
			let _ = DisputeVotes::<T>::clear_prefix(id, u32::MAX, None);
			Self::deposit_event(Event::Resolved { id, paid, ayes, nays });
			Ok(())
		}

		/// Cancel your own dare while it's still open.
		#[pallet::call_index(7)]
		#[pallet::weight(Weight::from_parts(40_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(2, 3)))]
		pub fn cancel(origin: OriginFor<T>, id: u64) -> DispatchResult {
			let who = ensure_signed(origin)?;
			let dare = Dares::<T>::get(id).ok_or(Error::<T>::NoDare)?;
			ensure!(dare.creator == who, Error::<T>::NotCreator);
			ensure!(dare.state == DareState::Open, Error::<T>::WrongState);

			T::Currency::release(
				&HoldReason::DareBounty.into(),
				&who,
				dare.bounty,
				Precision::Exact,
			)?;
			Dares::<T>::remove(id);
			Self::deposit_event(Event::Cancelled { id });
			Ok(())
		}

		/// Report a missed proof deadline: the dare reopens, the chicken is named.
		#[pallet::call_index(8)]
		#[pallet::weight(Weight::from_parts(30_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(2, 1)))]
		pub fn report_chicken(origin: OriginFor<T>, id: u64) -> DispatchResult {
			ensure_signed(origin)?;
			let mut chicken: Option<T::AccountId> = None;
			Dares::<T>::try_mutate(id, |maybe| -> DispatchResult {
				let dare = maybe.as_mut().ok_or(Error::<T>::NoDare)?;
				match &dare.state {
					DareState::Accepted { daredevil, proof_due } => {
						ensure!(
							frame_system::Pallet::<T>::block_number() > *proof_due,
							Error::<T>::NotTimedOut
						);
						chicken = Some(daredevil.clone());
						dare.state = DareState::Open;
						Ok(())
					},
					_ => Err(Error::<T>::WrongState.into()),
				}
			})?;
			let daredevil = chicken.expect("set in successful mutate; qed");
			let dare = Dares::<T>::get(id).expect("mutate succeeded, dare exists; qed");
			T::Chronicle::record(GameResult {
				kind: GameKind::Chicken,
				winner: dare.creator,
				loser: Some(daredevil.clone()),
				amount: dare.bounty.saturated_into(),
			});
			Self::deposit_event(Event::ChickenedOut { id, daredevil });
			Ok(())
		}
	}

	impl<T: Config> Pallet<T> {
		fn payout(dare: &Dare<T>, daredevil: &T::AccountId) -> DispatchResult {
			T::Currency::transfer_on_hold(
				&HoldReason::DareBounty.into(),
				&dare.creator,
				daredevil,
				dare.bounty,
				Precision::Exact,
				tokens::Restriction::Free,
				Fortitude::Polite,
			)?;
			T::Scoreboard::award(daredevil, T::DarePoints::get(), PointsReason::DareCompleted);
			T::Chronicle::record(GameResult {
				kind: GameKind::Dare,
				winner: daredevil.clone(),
				loser: Some(dare.creator.clone()),
				amount: dare.bounty.saturated_into(),
			});
			Ok(())
		}
	}
}
