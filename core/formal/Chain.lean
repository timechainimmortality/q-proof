import Lean

/-! Local, abstract chain-selection and confirmation contracts. Block identity
and common-prefix authenticity are assumptions; no SHA-256 or consensus refinement. -/
namespace QPA06

def confirmations (tip height : Nat) : Nat :=
  if height ≤ tip then tip - height + 1 else 0

theorem confirmed_not_future {tip height : Nat}
    (h : 0 < confirmations tip height) : height ≤ tip := by
  unfold confirmations at h
  split at h <;> omega

theorem confirmation_depth_iff {tip height depth : Nat} (hd : 0 < depth) :
    depth ≤ confirmations tip height ↔ height + depth ≤ tip + 1 := by
  unfold confirmations
  split <;> omega

theorem confirmation_inclusion_block (height : Nat) :
    confirmations height height = 1 := by simp [confirmations]

def selectedWork (held offered : Nat) : Nat :=
  if held < offered then offered else held

theorem held_work_never_decreases (held offered : Nat) :
    held ≤ selectedWork held offered := by
  unfold selectedWork
  split <;> omega

theorem equal_work_keeps_value (work : Nat) :
    selectedWork work work = work := by simp [selectedWork]

theorem strictly_heavier_offer_selected {held offered : Nat}
    (h : held < offered) : selectedWork held offered = offered := by
  simp [selectedWork, h]

-- A local pin is meaningful only if independently captured and retained.
def PinMatches (chain : Nat → Option Nat) (height id : Nat) : Prop :=
  chain height = some id

theorem changed_cutoff_rejected {before after : Nat → Option Nat}
    {height id : Nat} (old : PinMatches before height id)
    (changed : after height ≠ before height) :
    ¬ PinMatches after height id := by
  intro new
  exact changed (new.trans old.symm)

theorem retained_cutoff_preserves_prefix {before after : Nat → Option Nat}
    {height id : Nat}
    (old : PinMatches before height id)
    (new : PinMatches after height id)
    (commonPrefix : before height = after height →
      ∀ k, k ≤ height → before k = after k) :
    ∀ k, k ≤ height → before k = after k :=
  commonPrefix (old.trans new.symm)

#print axioms confirmed_not_future
#print axioms confirmation_depth_iff
#print axioms confirmation_inclusion_block
#print axioms held_work_never_decreases
#print axioms equal_work_keeps_value
#print axioms strictly_heavier_offer_selected
#print axioms changed_cutoff_rejected
#print axioms retained_cutoff_preserves_prefix
end QPA06
