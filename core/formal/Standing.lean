import Lean

/-!
QPA-01: abstract root-standing contract. V and U are verifier-derived valid
and unchecked anchor observations for a single output and a fixed view.
This formalizes a necessary condition for upstream standing, not its
TypeScript implementation or the cryptographic assumptions.
-/
namespace QPA01

structure Standing (V U : Nat → Nat → Prop)
    (key height cutoff funding : Nat) : Prop where
  anchor : V key height
  minimal : ∀ h, V key h → height ≤ h
  beforeRival : ∀ k h, k ≠ key → V k h → height < h
  beforeUnchecked : ∀ k h, k ≠ key → U k h → height < h
  anchorCut : height ≤ cutoff
  fundingCut : funding ≤ cutoff

theorem shared_view_unique {V U : Nat → Nat → Prop}
    {k j h l cutoff funding : Nat}
    (a : Standing V U k h cutoff funding)
    (b : Standing V U j l cutoff funding) : k = j := by
  by_cases e : k = j
  · exact e
  · have hl : h < l := a.beforeRival j l (Ne.symm e) b.anchor
    have lh : l < h := b.beforeRival k h e a.anchor
    exact False.elim (by omega : False)

theorem late_anchor_excluded {V U : Nat → Nat → Prop}
    {k h cutoff funding compromise : Nat}
    (a : Standing V U k h cutoff funding)
    (safeCut : cutoff ≤ compromise) (late : compromise < h) : False := by
  exact Nat.not_lt_of_ge (Nat.le_trans a.anchorCut safeCut) late

theorem earlier_rival_excluded {V U : Nat → Nat → Prop}
    {k j h l cutoff funding : Nat}
    (a : Standing V U k h cutoff funding)
    (distinct : j ≠ k) (known : V j l) (earlier : l ≤ h) : False := by
  exact Nat.not_lt_of_ge earlier (a.beforeRival j l distinct known)

theorem unchecked_rival_excluded {V U : Nat → Nat → Prop}
    {k j h l cutoff funding : Nat}
    (a : Standing V U k h cutoff funding)
    (distinct : j ≠ k) (known : U j l) (earlier : l ≤ h) : False := by
  exact Nat.not_lt_of_ge earlier (a.beforeUnchecked j l distinct known)

theorem late_funding_excluded {V U : Nat → Nat → Prop}
    {k h cutoff funding : Nat}
    (a : Standing V U k h cutoff funding)
    (late : cutoff < funding) : False := by
  exact Nat.not_lt_of_ge a.fundingCut late

#print axioms shared_view_unique
#print axioms late_anchor_excluded
#print axioms earlier_rival_excluded
#print axioms unchecked_rival_excluded
#print axioms late_funding_excluded
end QPA01

