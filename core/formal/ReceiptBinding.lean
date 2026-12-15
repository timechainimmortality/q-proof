import Lean

/-!
QPA-04: conditional receipt binding contract. The functions representing the
Bitcoin binding text and the shadow-signed encoding are abstract. Injectivity
is a separate cryptographic/encoding assumption, not a claim about a finite
hash being mathematically injective. Read these theorems over the admitted
finite set of observations for which no collision/forgery has occurred.
-/
namespace QPA04

structure Claim where
  network : Nat
  txid : Nat
  vout : Nat
  value : Nat
  address : Nat
  shadowKey : Nat
  version : Nat
  issued : Nat
  salt : Nat
  deriving DecidableEq

structure SignedPair where
  claim : Claim
  bitcoinSignature : Nat
  deriving DecidableEq

def claimMatches (c : Claim) (net tx out amount addr : Nat) : Prop :=
  c.network = net ∧ c.txid = tx ∧ c.vout = out ∧
  c.value = amount ∧ c.address = addr

theorem matched_network_unique {c : Claim} {a b tx out amount addr : Nat}
    (h : claimMatches c a tx out amount addr)
    (j : claimMatches c b tx out amount addr) : a = b :=
  h.1.symm.trans j.1

theorem matched_outpoint_unique {c : Claim} {net tx1 tx2 v1 v2 amount addr : Nat}
    (h : claimMatches c net tx1 v1 amount addr)
    (j : claimMatches c net tx2 v2 amount addr) : tx1 = tx2 ∧ v1 = v2 :=
  ⟨h.2.1.symm.trans j.2.1, h.2.2.1.symm.trans j.2.2.1⟩

theorem binding_change_excluded {B : Claim → Nat} {a b : Claim}
    (noCollision : B a = B b → a = b)
    (changed : a ≠ b) : B a ≠ B b :=
  fun e => changed (noCollision e)

theorem signed_pair_change_excluded {E : SignedPair → Nat} {a b : SignedPair}
    (noCollision : E a = E b → a = b)
    (changed : a ≠ b) : E a ≠ E b :=
  fun e => changed (noCollision e)

theorem receipt_recombination_excluded
    {E : SignedPair → Nat} {c : Claim} {a b : Nat}
    (noCollision : E ⟨c,a⟩ = E ⟨c,b⟩ → (SignedPair.mk c a) = ⟨c,b⟩)
    (same : E ⟨c,a⟩ = E ⟨c,b⟩) : a = b := by
  exact congrArg SignedPair.bitcoinSignature (noCollision same)

theorem authorization_from_observed_signing
    {E : SignedPair → Nat} {issued : SignedPair → Prop} {accepted : SignedPair → Prop}
    (noForgery : ∀ p, accepted p → ∃ q, issued q ∧ E q = E p)
    (noCollision : ∀ p q, issued q → E q = E p → q = p)
    {p : SignedPair} (h : accepted p) : issued p := by
  obtain ⟨q, hq, he⟩ := noForgery p h
  have same := noCollision p q hq he
  simpa [same] using hq

#print axioms matched_network_unique
#print axioms matched_outpoint_unique
#print axioms binding_change_excluded
#print axioms signed_pair_change_excluded
#print axioms receipt_recombination_excluded
#print axioms authorization_from_observed_signing
end QPA04
