//! # The Wall
//!
//! Ephemeral banter belongs on the statement store. The Wall is for posterity:
//! pay a fee (burned — you pay the chain itself, not a treasury) and your words
//! are carved into state forever. Crew members can react to posts; each unique
//! reaction awards the author a point. The current crown holder (season
//! champion) may pin one post of their choosing.

#![cfg_attr(not(feature = "std"), no_std)]

pub use pallet::*;

#[cfg(test)]
mod tests;

#[frame::pallet]
pub mod pallet {
	use arena_common::{AwardPoints, CrewInterface, CrownHolder, PointsReason};
	use frame::prelude::{fungible::Mutate as _, *};

	pub type BalanceOf<T> =
		<<T as Config>::Currency as fungible::Inspect<<T as frame_system::Config>::AccountId>>::Balance;

	#[pallet::config]
	pub trait Config: frame_system::Config {
		#[allow(deprecated)]
		type RuntimeEvent: From<Event<Self>> + IsType<<Self as frame_system::Config>::RuntimeEvent>;

		/// The native currency; the posting fee is burned from the author.
		type Currency: fungible::Inspect<Self::AccountId> + fungible::Mutate<Self::AccountId>;

		/// Membership check.
		type Crew: CrewInterface<Self::AccountId>;

		/// Points sink for reaction rewards.
		type Scoreboard: AwardPoints<Self::AccountId>;

		/// Who wears the crown (may pin posts).
		type Crown: CrownHolder<Self::AccountId>;

		/// Maximum post length in bytes.
		#[pallet::constant]
		type MaxPostLen: Get<u32>;

		/// Fee burned per post.
		#[pallet::constant]
		type PostFee: Get<BalanceOf<Self>>;
	}

	#[pallet::pallet]
	pub struct Pallet<T>(_);

	pub type PostText<T> = BoundedVec<u8, <T as Config>::MaxPostLen>;

	#[derive(
		Encode, Decode, DecodeWithMemTracking, MaxEncodedLen, TypeInfo, CloneNoBound,
		PartialEqNoBound, DebugNoBound,
	)]
	#[scale_info(skip_type_params(T))]
	pub struct Post<T: Config> {
		pub author: T::AccountId,
		pub text: PostText<T>,
		pub at: BlockNumberFor<T>,
		pub reactions: u32,
	}

	#[pallet::storage]
	pub type NextPostId<T: Config> = StorageValue<_, u64, ValueQuery>;

	#[pallet::storage]
	pub type Posts<T: Config> = StorageMap<_, Blake2_128Concat, u64, Post<T>>;

	/// (post, reactor) → emoji code. One reaction per member per post.
	#[pallet::storage]
	pub type Reactions<T: Config> =
		StorageDoubleMap<_, Blake2_128Concat, u64, Blake2_128Concat, T::AccountId, u8>;

	/// The crown holder's pinned post.
	#[pallet::storage]
	pub type Pinned<T: Config> = StorageValue<_, u64, OptionQuery>;

	#[pallet::event]
	#[pallet::generate_deposit(pub(super) fn deposit_event)]
	pub enum Event<T: Config> {
		/// Carved into the wall forever.
		Posted { id: u64, author: T::AccountId, text: PostText<T> },
		/// Someone reacted to a post.
		Reacted { id: u64, by: T::AccountId, emoji: u8 },
		/// The crown holder pinned a post.
		Pinned { id: u64, by: T::AccountId },
	}

	#[pallet::error]
	pub enum Error<T> {
		/// Caller is not a crew member.
		NotMember,
		/// No such post.
		NoPost,
		/// Already reacted to this post.
		AlreadyReacted,
		/// Reacting to your own post — nice try.
		SelfReaction,
		/// Only the crown holder can pin.
		NotCrowned,
		/// Post text is empty.
		Empty,
	}

	#[pallet::call]
	impl<T: Config> Pallet<T> {
		/// Burn the fee, carve the message.
		#[pallet::call_index(0)]
		#[pallet::weight(Weight::from_parts(40_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(3, 3)))]
		pub fn post(origin: OriginFor<T>, text: PostText<T>) -> DispatchResult {
			let author = ensure_signed(origin)?;
			ensure!(T::Crew::is_member(&author), Error::<T>::NotMember);
			ensure!(!text.is_empty(), Error::<T>::Empty);

			T::Currency::burn_from(
				&author,
				T::PostFee::get(),
				Preservation::Preserve,
				Precision::Exact,
				Fortitude::Polite,
			)?;

			let id = NextPostId::<T>::mutate(|n| {
				let id = *n;
				*n = n.saturating_add(1);
				id
			});
			Posts::<T>::insert(
				id,
				Post {
					author: author.clone(),
					text: text.clone(),
					at: frame_system::Pallet::<T>::block_number(),
					reactions: 0,
				},
			);
			Self::deposit_event(Event::Posted { id, author, text });
			Ok(())
		}

		/// React to a post (one reaction per member per post). The author earns a point.
		#[pallet::call_index(1)]
		#[pallet::weight(Weight::from_parts(25_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(3, 2)))]
		pub fn react(origin: OriginFor<T>, id: u64, emoji: u8) -> DispatchResult {
			let by = ensure_signed(origin)?;
			ensure!(T::Crew::is_member(&by), Error::<T>::NotMember);
			let mut post = Posts::<T>::get(id).ok_or(Error::<T>::NoPost)?;
			ensure!(post.author != by, Error::<T>::SelfReaction);
			ensure!(!Reactions::<T>::contains_key(id, &by), Error::<T>::AlreadyReacted);

			Reactions::<T>::insert(id, &by, emoji);
			post.reactions = post.reactions.saturating_add(1);
			T::Scoreboard::award(&post.author, 1, PointsReason::WallReaction);
			Posts::<T>::insert(id, post);
			Self::deposit_event(Event::Reacted { id, by, emoji });
			Ok(())
		}

		/// Pin a post. Crown holder only.
		#[pallet::call_index(2)]
		#[pallet::weight(Weight::from_parts(20_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(2, 1)))]
		pub fn pin(origin: OriginFor<T>, id: u64) -> DispatchResult {
			let by = ensure_signed(origin)?;
			ensure!(T::Crown::crown_holder().as_ref() == Some(&by), Error::<T>::NotCrowned);
			ensure!(Posts::<T>::contains_key(id), Error::<T>::NoPost);

			Pinned::<T>::put(id);
			Self::deposit_event(Event::Pinned { id, by });
			Ok(())
		}
	}
}
