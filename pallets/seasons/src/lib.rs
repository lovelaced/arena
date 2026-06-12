//! # Seasons
//!
//! The cross-game scoreboard. Dares, duels, and wall reactions all feed points
//! into the current season. When a season's block count elapses, `on_initialize`
//! closes it: the top scorer is crowned champion, recorded in the hall of fame,
//! and holds the crown — which carries actual on-chain power (set the chain
//! motto here; pin posts on the wall) — until someone takes it from them next
//! season. Ties on points mean the crown stays unawarded; settle it properly.

#![cfg_attr(not(feature = "std"), no_std)]

pub use pallet::*;

#[cfg(test)]
mod tests;

#[frame::pallet]
pub mod pallet {
	use arena_common::{AwardPoints, CrownHolder, GameResult, PointsReason, RecordResult};
	use frame::prelude::*;

	#[pallet::config]
	pub trait Config: frame_system::Config {
		#[allow(deprecated)]
		type RuntimeEvent: From<Event<Self>> + IsType<<Self as frame_system::Config>::RuntimeEvent>;

		/// Season length in blocks.
		#[pallet::constant]
		type SeasonLength: Get<BlockNumberFor<Self>>;

		/// Maximum motto length in bytes.
		#[pallet::constant]
		type MaxMottoLen: Get<u32>;
	}

	#[pallet::pallet]
	pub struct Pallet<T>(_);

	pub type Motto<T> = BoundedVec<u8, <T as Config>::MaxMottoLen>;

	#[pallet::storage]
	pub type CurrentSeason<T: Config> = StorageValue<_, u32, ValueQuery>;

	/// Block at which the current season started.
	#[pallet::storage]
	pub type SeasonStart<T: Config> = StorageValue<_, BlockNumberFor<T>, ValueQuery>;

	/// (season, account) → points.
	#[pallet::storage]
	pub type Points<T: Config> =
		StorageDoubleMap<_, Twox64Concat, u32, Blake2_128Concat, T::AccountId, u64, ValueQuery>;

	/// The reigning champion and the season they won.
	#[pallet::storage]
	pub type Crown<T: Config> = StorageValue<_, (T::AccountId, u32), OptionQuery>;

	/// Hall of fame: season → (champion, points).
	#[pallet::storage]
	pub type HallOfFame<T: Config> = StorageMap<_, Twox64Concat, u32, (T::AccountId, u64)>;

	/// The champion's motto, displayed by frontends. Crown holder sets it.
	#[pallet::storage]
	pub type ChainMotto<T: Config> = StorageValue<_, Motto<T>, OptionQuery>;

	/// How many chronicle records are kept before the oldest is pruned.
	pub const HISTORY_KEEP: u64 = 512;

	/// Monotonic id of the next chronicle record.
	#[pallet::storage]
	pub type NextRecordId<T: Config> = StorageValue<_, u64, ValueQuery>;

	/// The permanent(ish) record: id → (result, season, block). The most
	/// recent [`HISTORY_KEEP`] entries are retained.
	#[pallet::storage]
	pub type History<T: Config> = StorageMap<
		_,
		Twox64Concat,
		u64,
		(GameResult<T::AccountId>, u32, BlockNumberFor<T>),
	>;

	#[pallet::event]
	#[pallet::generate_deposit(pub(super) fn deposit_event)]
	pub enum Event<T: Config> {
		/// Points were awarded.
		PointsAwarded {
			who: T::AccountId,
			points: u32,
			reason: PointsReason,
			season: u32,
		},
		/// A season ended. `champion` is `None` on a tie or an empty season.
		SeasonEnded { season: u32, champion: Option<(T::AccountId, u64)> },
		/// A new champion wears the crown.
		Crowned { who: T::AccountId, season: u32 },
		/// The champion set a new chain motto.
		MottoSet { motto: Motto<T> },
	}

	#[pallet::error]
	pub enum Error<T> {
		/// Only the crown holder may do this.
		NotCrowned,
	}

	#[pallet::hooks]
	impl<T: Config> Hooks<BlockNumberFor<T>> for Pallet<T> {
		fn on_initialize(now: BlockNumberFor<T>) -> Weight {
			let start = SeasonStart::<T>::get();
			if now.saturating_sub(start) >= T::SeasonLength::get() {
				Self::end_season(now);
				// One pass over current-season scores (bounded by crew size)
				// plus a handful of writes.
				T::DbWeight::get().reads_writes(20, 6)
			} else {
				T::DbWeight::get().reads(1)
			}
		}
	}

	#[pallet::call]
	impl<T: Config> Pallet<T> {
		/// Set the chain motto. Crown holder only.
		#[pallet::call_index(0)]
		#[pallet::weight(Weight::from_parts(20_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(1, 1)))]
		pub fn set_motto(origin: OriginFor<T>, motto: Motto<T>) -> DispatchResult {
			let who = ensure_signed(origin)?;
			ensure!(
				Crown::<T>::get().map(|(holder, _)| holder) == Some(who),
				Error::<T>::NotCrowned
			);
			ChainMotto::<T>::put(&motto);
			Self::deposit_event(Event::MottoSet { motto });
			Ok(())
		}

		/// End the current season immediately. Root only.
		#[pallet::call_index(1)]
		#[pallet::weight(Weight::from_parts(100_000_000, 0).saturating_add(T::DbWeight::get().reads_writes(20, 6)))]
		pub fn force_end_season(origin: OriginFor<T>) -> DispatchResult {
			ensure_root(origin)?;
			Self::end_season(frame_system::Pallet::<T>::block_number());
			Ok(())
		}
	}

	impl<T: Config> Pallet<T> {
		fn end_season(now: BlockNumberFor<T>) {
			let season = CurrentSeason::<T>::get();

			// Find the unique top scorer. Iteration is bounded by crew size.
			let mut best: Option<(T::AccountId, u64)> = None;
			let mut tied = false;
			for (who, points) in Points::<T>::iter_prefix(season) {
				match &best {
					Some((_, top)) if points > *top => {
						best = Some((who, points));
						tied = false;
					},
					Some((_, top)) if points == *top => tied = true,
					None => best = Some((who, points)),
					_ => {},
				}
			}

			let champion = match (best, tied) {
				(Some((who, points)), false) => Some((who, points)),
				_ => None,
			};

			if let Some((ref who, points)) = champion {
				HallOfFame::<T>::insert(season, (who.clone(), points));
				Crown::<T>::put((who.clone(), season));
				Self::deposit_event(Event::Crowned { who: who.clone(), season });
			}
			Self::deposit_event(Event::SeasonEnded { season, champion });

			CurrentSeason::<T>::put(season.saturating_add(1));
			SeasonStart::<T>::put(now);
		}

		/// Points of an account in the current season.
		pub fn current_points(who: &T::AccountId) -> u64 {
			Points::<T>::get(CurrentSeason::<T>::get(), who)
		}
	}

	impl<T: Config> AwardPoints<T::AccountId> for Pallet<T> {
		fn award(who: &T::AccountId, points: u32, reason: PointsReason) {
			let season = CurrentSeason::<T>::get();
			Points::<T>::mutate(season, who, |p| *p = p.saturating_add(points as u64));
			Self::deposit_event(Event::PointsAwarded {
				who: who.clone(),
				points,
				reason,
				season,
			});
		}
	}

	impl<T: Config> CrownHolder<T::AccountId> for Pallet<T> {
		fn crown_holder() -> Option<T::AccountId> {
			Crown::<T>::get().map(|(who, _)| who)
		}
	}

	impl<T: Config> RecordResult<T::AccountId> for Pallet<T> {
		fn record(result: GameResult<T::AccountId>) {
			let id = NextRecordId::<T>::mutate(|n| {
				let id = *n;
				*n = n.saturating_add(1);
				id
			});
			History::<T>::insert(
				id,
				(
					result,
					CurrentSeason::<T>::get(),
					frame_system::Pallet::<T>::block_number(),
				),
			);
			if id >= HISTORY_KEEP {
				History::<T>::remove(id - HISTORY_KEEP);
			}
		}
	}
}
