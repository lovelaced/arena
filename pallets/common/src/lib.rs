//! Shared traits wiring the arena game pallets together.
//!
//! Game pallets stay decoupled from each other: they talk through these traits,
//! and the runtime decides who implements what (crew → membership, seasons →
//! points & crown).

#![cfg_attr(not(feature = "std"), no_std)]

use codec::{Decode, DecodeWithMemTracking, Encode, MaxEncodedLen};
use scale_info::TypeInfo;

/// Why points were awarded. Carried into events so the frontend can tell stories.
#[derive(
	Clone, Copy, PartialEq, Eq, Debug, Encode, Decode, DecodeWithMemTracking, TypeInfo, MaxEncodedLen,
)]
pub enum PointsReason {
	/// Completed a dare and the creator (or the crew) confirmed it.
	DareCompleted,
	/// Won a commit-reveal duel.
	DuelWon,
	/// A wall post collected a reaction.
	WallReaction,
	/// Called a real-world match right in the book.
	MatchWon,
	/// Anything else (root-awarded, future games).
	Other,
}

/// Membership oracle. Implemented by `pallet-arena-crew`.
pub trait CrewInterface<AccountId> {
	/// Is `who` a member of the crew?
	fn is_member(who: &AccountId) -> bool;
	/// Number of current members (used for vote quorums).
	fn member_count() -> u32;
}

/// Points sink. Implemented by `pallet-arena-seasons`.
pub trait AwardPoints<AccountId> {
	/// Award `points` to `who` in the current season.
	fn award(who: &AccountId, points: u32, reason: PointsReason);
}

/// Who currently holds the crown (champion of the last completed season).
/// Implemented by `pallet-arena-seasons`.
pub trait CrownHolder<AccountId> {
	fn crown_holder() -> Option<AccountId>;
}

/// What kind of contest a chronicle record describes.
#[derive(
	Clone, Copy, PartialEq, Eq, Debug, Encode, Decode, DecodeWithMemTracking, TypeInfo, MaxEncodedLen,
)]
pub enum GameKind {
	/// A duel settled; loser's stake moved.
	Duel,
	/// A duel won by timeout forfeit.
	DuelForfeit,
	/// A dare completed and paid.
	Dare,
	/// A dare's proof deadline blown; the daredevil chickened out.
	Chicken,
	/// A winning bet on the book; amount is the profit cut.
	Bet,
}

/// One settled result for the permanent record. `amount` is in plancks
/// (the chain-wide u128 balance).
#[derive(
	Clone, PartialEq, Eq, Debug, Encode, Decode, DecodeWithMemTracking, TypeInfo, MaxEncodedLen,
)]
pub struct GameResult<AccountId> {
	pub kind: GameKind,
	pub winner: AccountId,
	pub loser: Option<AccountId>,
	pub amount: u128,
}

/// Chronicle sink: who won what. Implemented by `pallet-arena-seasons`.
pub trait RecordResult<AccountId> {
	fn record(result: GameResult<AccountId>);
}

/// No-op implementations for tests and optional wiring.
impl<A> AwardPoints<A> for () {
	fn award(_: &A, _: u32, _: PointsReason) {}
}
impl<A> CrownHolder<A> for () {
	fn crown_holder() -> Option<A> {
		None
	}
}
impl<A> RecordResult<A> for () {
	fn record(_: GameResult<A>) {}
}

/// Fan a result out to several sinks (e.g. the chronicle and the loot table).
impl<A: Clone, X: RecordResult<A>, Y: RecordResult<A>> RecordResult<A> for (X, Y) {
	fn record(result: GameResult<A>) {
		X::record(result.clone());
		Y::record(result);
	}
}
