import Lean

/-!
QPA-10: completeness of funding evidence (the honest-coin side).

The other models show that nothing false gains standing. This one shows that
an honest coin is never shut out because the verifier cannot date its funding.

A verifier holds a block record that starts at its checkpoint `cp`. A coin's
funding block is `fund`. The verifier accepts three kinds of evidence that bound
the funding height from above:

* `merkle`  : a Merkle proof into a block it holds (needs `cp ≤ fund`);
* `spend s` : a confirmed transaction at height `s` that spends the coin's txid
              (Bitcoin confirmed the funding at or below the spend, so `fund ≤ s`);
* `pinned`  : raw headers linking the funding block back from the next pinned
              block below the checkpoint (needs `fund < cp`).

`Evidence` is what an honest owner can present; `bound` is the height the
verifier derives. Standing needs a derived bound at or below the cutoff.
This is a contract model, not a refinement of the TypeScript.
-/
namespace QPA10

inductive Evidence where
  | merkle
  | spend (s : Nat)
  | pinned

/-- The funding bound the verifier derives from one piece of evidence,
    or `none` when the evidence does not apply. -/
def bound (cp fund : Nat) : Evidence → Option Nat
  | .merkle  => if cp ≤ fund then some fund else none
  | .spend s => if fund ≤ s then some s else none
  | .pinned  => if fund < cp then some fund else none

/-- Soundness: a derived bound never understates the funding height. -/
theorem bound_sound {cp fund b : Nat} {e : Evidence}
    (h : bound cp fund e = some b) : fund ≤ b := by
  cases e with
  | merkle =>
      simp only [bound] at h
      split at h <;> simp_all
  | spend s =>
      simp only [bound] at h
      split at h
      · cases h; assumption
      · simp at h
  | pinned =>
      simp only [bound] at h
      split at h <;> simp_all

/-- Completeness: every funded coin has evidence whose bound is its exact
    funding height, whether it was confirmed before or after the checkpoint. -/
theorem exact_bound_exists (cp fund : Nat) :
    ∃ e, bound cp fund e = some fund := by
  by_cases h : cp ≤ fund
  · exact ⟨.merkle, by simp [bound, h]⟩
  · exact ⟨.pinned, by simp [bound, Nat.lt_of_not_le h]⟩

/-- An honest coin funded at or before the cutoff always has evidence that
    satisfies the funding condition of standing. -/
theorem honest_funding_admitted {cp fund cutoff : Nat}
    (early : fund ≤ cutoff) :
    ∃ e b, bound cp fund e = some b ∧ b ≤ cutoff := by
  obtain ⟨e, he⟩ := exact_bound_exists cp fund
  exact ⟨e, fund, he, early⟩

/-- A spent coin needs no old headers: its own confirmed spend suffices
    whenever the spend itself is at or before the cutoff. -/
theorem spent_coin_admitted {cp fund s cutoff : Nat}
    (spentAfter : fund ≤ s) (spendEarly : s ≤ cutoff) :
    ∃ b, bound cp fund (.spend s) = some b ∧ b ≤ cutoff :=
  ⟨s, by simp [bound, spentAfter], spendEarly⟩

/-- The earlier rule accepted only a Merkle proof from the checkpoint on. -/
def boundMerkleOnly (cp fund : Nat) : Option Nat :=
  if cp ≤ fund then some fund else none

/-- Regression: under the earlier rule, every coin funded before the
    checkpoint is shut out, however early it was committed. -/
theorem merkle_only_excludes_old (cp fund : Nat) (old : fund < cp) :
    boundMerkleOnly cp fund = none := by
  simp [boundMerkleOnly, Nat.not_le_of_lt old]

/-- The current rule's bounds agree with the earlier rule wherever the
    earlier rule gave one, so no coin it admitted is now refused. -/
theorem extends_merkle_only {cp fund b : Nat}
    (h : boundMerkleOnly cp fund = some b) : bound cp fund .merkle = some b := by
  simpa [boundMerkleOnly, bound] using h

#print axioms bound_sound
#print axioms exact_bound_exists
#print axioms honest_funding_admitted
#print axioms spent_coin_admitted
#print axioms merkle_only_excludes_old
#print axioms extends_merkle_only
end QPA10
