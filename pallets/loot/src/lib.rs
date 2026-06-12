//! # Loot
//!
//! Win something, maybe win something *extra*. Every chronicled victory
//! (duels, dares, winning bets) rolls against the drop table; hits mint a
//! trophy NFT with a rarity tier straight into the winner's account.
//!
//! Entropy comes from the runtime's `Entropy` source — on a parachain that's
//! derived from the relay parent's storage root (unpredictable to players;
//! only our own collator could even try to grind it) mixed with the parent
//! hash and the record id. No oracle, no VRF service, just the relay.
//!
//! Trophies are ordinary `pallet-nfts` items in a collection owned by this
//! pallet's account, so they show up in any NFT-aware wallet — and once the
//! Asset Hub channel is open, they can travel.

#![cfg_attr(not(feature = "std"), no_std)]

pub use pallet::*;

#[cfg(test)]
mod tests;

#[frame::pallet]
pub mod pallet {
	use arena_common::{GameKind, GameResult, RecordResult};
	use frame::prelude::{fungible::Inspect as _, fungible::Mutate as FungibleMutate, *};
	use frame::traits::tokens::nonfungibles_v2::{Create, Mutate};
	use pallet_nfts::{CollectionConfig, CollectionSettings, ItemConfig, MintSettings};

	pub type BalanceOf<T> =
		<<T as Config>::Funding as fungible::Inspect<<T as frame_system::Config>::AccountId>>::Balance;

	#[pallet::config]
	pub trait Config: frame_system::Config + pallet_nfts::Config {
		#[allow(deprecated)]
		type RuntimeEvent: From<Event<Self>> + IsType<<Self as frame_system::Config>::RuntimeEvent>;

		/// 32 bytes of entropy, fresh each block (relay-derived in production).
		type Entropy: Get<[u8; 32]>;

		/// The native currency. The pallet mints its own budget to cover NFT
		/// collection/item deposits — the chain funds its own prize printer.
		/// (Named `Funding` to avoid clashing with `pallet_nfts::Config::Currency`.)
		type Funding: fungible::Inspect<Self::AccountId> + FungibleMutate<Self::AccountId>;

		/// Balance the trophy account is topped up to when it runs low.
		#[pallet::constant]
		type TrophyBudget: Get<BalanceOf<Self>>;

		/// Drop chance per win, in percent (0–100).
		#[pallet::constant]
		type DropChancePercent: Get<u32>;

		/// Account that owns the trophy collection.
		#[pallet::constant]
		type PalletId: Get<PalletId>;
	}

	#[pallet::pallet]
	pub struct Pallet<T>(_);

	#[derive(
		Clone, Copy, PartialEq, Eq, Debug, Encode, Decode, DecodeWithMemTracking, TypeInfo,
		MaxEncodedLen,
	)]
	pub enum Rarity {
		/// ~70% of drops.
		Common,
		/// ~25% of drops.
		Rare,
		/// ~5% of drops. Frame it.
		Legendary,
	}

	/// The trophy collection, created lazily on the first drop.
	#[pallet::storage]
	pub type TrophyCollection<T: Config> = StorageValue<_, T::CollectionId, OptionQuery>;

	#[pallet::storage]
	pub type NextTrophy<T: Config> = StorageValue<_, u32, ValueQuery>;

	/// item id → (rarity, source kind, winner). The provenance of every drop.
	#[pallet::storage]
	pub type Drops<T: Config> =
		StorageMap<_, Twox64Concat, u32, (Rarity, GameKind, T::AccountId)>;

	#[pallet::event]
	#[pallet::generate_deposit(pub(super) fn deposit_event)]
	pub enum Event<T: Config> {
		/// The chain liked your win.
		LootDropped { who: T::AccountId, item: u32, rarity: Rarity, from: GameKind },
	}

	impl<T: Config> Pallet<T>
	where
		T::ItemId: From<u32>,
	{
		fn account() -> T::AccountId {
			T::PalletId::get().into_account_truncating()
		}

		/// Deposits for the collection and each item come out of the pallet
		/// account; keep it solvent by minting up to the budget.
		fn ensure_funding() {
			let account = Self::account();
			let budget = T::TrophyBudget::get();
			let free = T::Funding::balance(&account);
			if free < budget {
				let _ = T::Funding::mint_into(&account, budget.saturating_sub(free));
			}
		}

		fn ensure_collection() -> Result<T::CollectionId, DispatchError> {
			if let Some(c) = TrophyCollection::<T>::get() {
				return Ok(c);
			}
			let owner = Self::account();
			let config = CollectionConfig {
				settings: CollectionSettings::all_enabled(),
				max_supply: None,
				mint_settings: MintSettings::default(),
			};
			let collection =
				<pallet_nfts::Pallet<T> as Create<T::AccountId, _>>::create_collection(
					&owner, &owner, &config,
				)?;
			TrophyCollection::<T>::put(&collection);
			Ok(collection)
		}

		fn roll(result: &GameResult<T::AccountId>) {
			// Only real victories drop loot.
			if !matches!(result.kind, GameKind::Duel | GameKind::Dare | GameKind::Bet) {
				return;
			}
			let seed = blake2_256(
				&(T::Entropy::get(), NextTrophy::<T>::get(), &result.winner).encode(),
			);
			if (seed[0] as u32) % 100 >= T::DropChancePercent::get() {
				return;
			}
			let rarity = match seed[1] % 100 {
				0..=4 => Rarity::Legendary,
				5..=29 => Rarity::Rare,
				_ => Rarity::Common,
			};

			Self::ensure_funding();
			let Ok(collection) = Self::ensure_collection() else { return };
			let item = NextTrophy::<T>::mutate(|n| {
				let i = *n;
				*n = n.saturating_add(1);
				i
			});
			if <pallet_nfts::Pallet<T> as Mutate<T::AccountId, ItemConfig>>::mint_into(
				&collection,
				&item.into(),
				&result.winner,
				&ItemConfig::default(),
				true,
			)
			.is_err()
			{
				return;
			}
			Drops::<T>::insert(item, (rarity, result.kind, result.winner.clone()));
			Self::deposit_event(Event::LootDropped {
				who: result.winner.clone(),
				item,
				rarity,
				from: result.kind,
			});
		}
	}

	impl<T: Config> RecordResult<T::AccountId> for Pallet<T>
	where
		T::ItemId: From<u32>,
	{
		fn record(result: GameResult<T::AccountId>) {
			Self::roll(&result);
		}
	}
}
