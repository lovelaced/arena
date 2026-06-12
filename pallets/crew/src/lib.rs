//! # Crew pallet
//!
//! The invite-only roster of the arena chain. Members:
//! - are invited by an existing member and join with a unique nickname,
//! - get a statement-store allowance written to the well-known
//!   `:statement_allowance:<account>` key, which is what the node-side statement
//!   store checks before accepting gossip from an account — membership *is*
//!   chat access on this chain,
//! - can be kicked by root (sudo), which also revokes the allowance.
//!
//! Founding members are seeded via genesis config.

#![cfg_attr(not(feature = "std"), no_std)]

extern crate alloc;

pub use pallet::*;

#[cfg(test)]
mod tests;

#[frame::pallet]
pub mod pallet {
	use arena_common::CrewInterface;
	use frame::prelude::*;
	use sp_statement_store::StatementAllowance;

	#[pallet::config]
	pub trait Config: frame_system::Config {
		#[allow(deprecated)]
		type RuntimeEvent: From<Event<Self>> + IsType<<Self as frame_system::Config>::RuntimeEvent>;

		/// Maximum nickname length in bytes.
		#[pallet::constant]
		type MaxNickLen: Get<u32>;

		/// Hard cap on crew size.
		#[pallet::constant]
		type MaxMembers: Get<u32>;

		/// Statement-store allowance granted to each member: max concurrent statements.
		#[pallet::constant]
		type StatementCount: Get<u32>;

		/// Statement-store allowance granted to each member: max total bytes.
		#[pallet::constant]
		type StatementBytes: Get<u32>;
	}

	#[pallet::pallet]
	pub struct Pallet<T>(_);

	pub type NickOf<T> = BoundedVec<u8, <T as Config>::MaxNickLen>;

	#[derive(
		Encode, Decode, DecodeWithMemTracking, MaxEncodedLen, TypeInfo, CloneNoBound,
		PartialEqNoBound, DebugNoBound,
	)]
	#[scale_info(skip_type_params(T))]
	pub struct MemberInfo<T: Config> {
		pub nickname: NickOf<T>,
		pub joined: BlockNumberFor<T>,
		pub invited_by: Option<T::AccountId>,
	}

	/// The crew roster.
	#[pallet::storage]
	pub type Members<T: Config> = CountedStorageMap<_, Blake2_128Concat, T::AccountId, MemberInfo<T>>;

	/// Pending invites: invitee → inviter.
	#[pallet::storage]
	pub type Invites<T: Config> = StorageMap<_, Blake2_128Concat, T::AccountId, T::AccountId>;

	/// Nickname uniqueness index.
	#[pallet::storage]
	pub type NickOwner<T: Config> = StorageMap<_, Blake2_128Concat, NickOf<T>, T::AccountId>;

	#[pallet::event]
	#[pallet::generate_deposit(pub(super) fn deposit_event)]
	pub enum Event<T: Config> {
		/// A member invited someone to the crew.
		Invited { inviter: T::AccountId, invitee: T::AccountId },
		/// The invitee joined the crew.
		Joined { who: T::AccountId, nickname: NickOf<T> },
		/// A member changed their nickname.
		NicknameChanged { who: T::AccountId, nickname: NickOf<T> },
		/// A member was removed (root).
		Kicked { who: T::AccountId },
	}

	#[pallet::error]
	pub enum Error<T> {
		/// Caller is not a crew member.
		NotMember,
		/// Account is already a crew member.
		AlreadyMember,
		/// Account already has a pending invite.
		AlreadyInvited,
		/// No pending invite for this account.
		NoInvite,
		/// Nickname already taken.
		NickTaken,
		/// Nickname is empty.
		NickEmpty,
		/// The crew is full.
		CrewFull,
	}

	#[pallet::genesis_config]
	#[derive(DefaultNoBound)]
	pub struct GenesisConfig<T: Config> {
		/// Founding members: (account, nickname).
		pub founders: alloc::vec::Vec<(T::AccountId, alloc::vec::Vec<u8>)>,
	}

	#[pallet::genesis_build]
	impl<T: Config> BuildGenesisConfig for GenesisConfig<T> {
		fn build(&self) {
			for (who, nick) in &self.founders {
				let nickname: NickOf<T> =
					nick.clone().try_into().expect("genesis nickname too long");
				assert!(!nickname.is_empty(), "genesis nickname empty");
				assert!(
					!Members::<T>::contains_key(who),
					"duplicate genesis crew member"
				);
				assert!(
					!NickOwner::<T>::contains_key(&nickname),
					"duplicate genesis nickname"
				);
				Pallet::<T>::insert_member(who.clone(), nickname, None);
			}
		}
	}

	#[pallet::call]
	impl<T: Config> Pallet<T> {
		/// Invite an account into the crew. Members only.
		#[pallet::call_index(0)]
		#[pallet::weight(Weight::from_parts(20_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(3, 1)))]
		pub fn invite(origin: OriginFor<T>, invitee: T::AccountId) -> DispatchResult {
			let inviter = ensure_signed(origin)?;
			ensure!(Members::<T>::contains_key(&inviter), Error::<T>::NotMember);
			ensure!(!Members::<T>::contains_key(&invitee), Error::<T>::AlreadyMember);
			ensure!(!Invites::<T>::contains_key(&invitee), Error::<T>::AlreadyInvited);
			ensure!(
				Members::<T>::count().saturating_add(1) <= T::MaxMembers::get(),
				Error::<T>::CrewFull
			);

			Invites::<T>::insert(&invitee, &inviter);
			Self::deposit_event(Event::Invited { inviter, invitee });
			Ok(())
		}

		/// Accept a pending invite and join with a unique nickname.
		#[pallet::call_index(1)]
		#[pallet::weight(Weight::from_parts(30_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(4, 4)))]
		pub fn join(origin: OriginFor<T>, nickname: NickOf<T>) -> DispatchResult {
			let who = ensure_signed(origin)?;
			let inviter = Invites::<T>::get(&who).ok_or(Error::<T>::NoInvite)?;
			ensure!(!nickname.is_empty(), Error::<T>::NickEmpty);
			ensure!(!NickOwner::<T>::contains_key(&nickname), Error::<T>::NickTaken);
			ensure!(
				Members::<T>::count().saturating_add(1) <= T::MaxMembers::get(),
				Error::<T>::CrewFull
			);

			Invites::<T>::remove(&who);
			Self::insert_member(who.clone(), nickname.clone(), Some(inviter));
			Self::deposit_event(Event::Joined { who, nickname });
			Ok(())
		}

		/// Change your nickname.
		#[pallet::call_index(2)]
		#[pallet::weight(Weight::from_parts(20_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(3, 3)))]
		pub fn set_nickname(origin: OriginFor<T>, nickname: NickOf<T>) -> DispatchResult {
			let who = ensure_signed(origin)?;
			ensure!(!nickname.is_empty(), Error::<T>::NickEmpty);
			let mut info = Members::<T>::get(&who).ok_or(Error::<T>::NotMember)?;
			ensure!(!NickOwner::<T>::contains_key(&nickname), Error::<T>::NickTaken);

			NickOwner::<T>::remove(&info.nickname);
			NickOwner::<T>::insert(&nickname, &who);
			info.nickname = nickname.clone();
			Members::<T>::insert(&who, info);
			Self::deposit_event(Event::NicknameChanged { who, nickname });
			Ok(())
		}

		/// Remove a member. Root only — settle it in the arena, not in DMs.
		#[pallet::call_index(3)]
		#[pallet::weight(Weight::from_parts(30_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(2, 4)))]
		pub fn kick(origin: OriginFor<T>, who: T::AccountId) -> DispatchResult {
			ensure_root(origin)?;
			let info = Members::<T>::take(&who).ok_or(Error::<T>::NotMember)?;
			NickOwner::<T>::remove(&info.nickname);
			Self::revoke_statement_allowance(&who);
			Self::deposit_event(Event::Kicked { who });
			Ok(())
		}
	}

	impl<T: Config> Pallet<T> {
		fn insert_member(
			who: T::AccountId,
			nickname: NickOf<T>,
			invited_by: Option<T::AccountId>,
		) {
			NickOwner::<T>::insert(&nickname, &who);
			Members::<T>::insert(
				&who,
				MemberInfo {
					nickname,
					joined: frame_system::Pallet::<T>::block_number(),
					invited_by,
				},
			);
			Self::grant_statement_allowance(&who);
		}

		/// Write the member's statement-store allowance to the well-known raw key
		/// the node-side store reads (`:statement_allowance:<account-bytes>`).
		fn grant_statement_allowance(who: &T::AccountId) {
			let key = sp_statement_store::statement_allowance_key(who.encode());
			frame::deps::frame_support::storage::unhashed::put(
				&key,
				&StatementAllowance::new(T::StatementCount::get(), T::StatementBytes::get()),
			);
		}

		fn revoke_statement_allowance(who: &T::AccountId) {
			let key = sp_statement_store::statement_allowance_key(who.encode());
			frame::deps::frame_support::storage::unhashed::kill(&key);
		}

		/// Nickname of a member, if any. Used by frontends via state queries.
		pub fn nickname(who: &T::AccountId) -> Option<NickOf<T>> {
			Members::<T>::get(who).map(|m| m.nickname)
		}
	}

	impl<T: Config> CrewInterface<T::AccountId> for Pallet<T> {
		fn is_member(who: &T::AccountId) -> bool {
			Members::<T>::contains_key(who)
		}
		fn member_count() -> u32 {
			Members::<T>::count()
		}
	}
}
