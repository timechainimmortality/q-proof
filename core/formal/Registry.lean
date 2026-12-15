import Lean

/-! QPA-08: structural Merkle shape and local ledger observation contracts.
Byte encodings, signature security, hash collisions and completeness remain
separate assumptions. Nothing here identifies an unseen registry fork. -/
namespace QPA08

def steps : Nat → Nat → Nat → Nat
  | 0, _, _ => 0
  | fuel + 1, width, pos =>
    if width ≤ 1 then 0
    else (if pos % 2 = 1 ∨ pos + 1 < width then 1 else 0) +
      steps fuel ((width + 1) / 2) (pos / 2)

theorem steps_le_fuel (fuel width pos : Nat) :
    steps fuel width pos ≤ fuel := by
  induction fuel generalizing width pos with
  | zero => simp [steps]
  | succ fuel ih =>
    simp only [steps]
    split
    · omega
    · have h := ih ((width + 1) / 2) (pos / 2)
      split <;> omega

theorem path_at_most_eight (width pos : Nat) :
    steps 8 width pos ≤ 8 :=
  steps_le_fuel 8 width pos

theorem ceil_half_bound {width bound : Nat}
    (h : width ≤ 2 * bound) : (width + 1) / 2 ≤ bound := by
  omega

def reducedWidth : Nat → Nat → Nat
  | 0, width => width
  | fuel + 1, width => reducedWidth fuel ((width + 1) / 2)

theorem width_after_eight {width : Nat} (h : width ≤ 256) :
    reducedWidth 8 width ≤ 1 := by
  simp [reducedWidth]
  omega

theorem leaf_node_tag_distinct (a b : List Nat) :
    0 :: a ≠ 1 :: b := by simp

structure Head where
  height : Nat
  firstSeq : Nat
  lastSeq : Nat
  count : Nat
  previous : Nat
  root : Nat
  deriving DecidableEq

def WellFormed (a : Head) : Prop :=
  0 < a.height ∧ 0 < a.firstSeq ∧ 0 < a.count ∧
  a.count ≤ 256 ∧ a.firstSeq + a.count = a.lastSeq + 1

def Successor (hash : Head → Nat) (a b : Head) : Prop :=
  b.height = a.height + 1 ∧ b.firstSeq = a.lastSeq + 1 ∧
  b.previous = hash a

theorem index_sequence_in_range {a : Head} {i : Nat}
    (valid : WellFormed a) (inside : i < a.count) :
    a.firstSeq + i ≤ a.lastSeq := by
  have h := valid.2.2.2.2
  omega

theorem successor_disjoint_ranges {hash : Head → Nat} {a b : Head}
    (h : Successor hash a b) {i j : Nat}
    (ha : i ≤ a.lastSeq) (hb : b.firstSeq ≤ j) : i < j := by
  have hs := h.2.1
  omega

theorem successor_binds_parent {hash : Head → Nat} {a b c : Head}
    (hab : Successor hash a b) (hcb : Successor hash c b)
    (collisionFree : hash a = hash c → a = c) : a = c :=
  collisionFree (hab.2.2.symm.trans hcb.2.2)

structure World where
  visible : List Nat
  withheld : List Nat

theorem no_sound_complete_classifier (judge : List Nat → Bool) :
    ¬ (∀ w : World, judge w.visible = true ↔ w.withheld = []) := by
  intro h
  have yes := (h ⟨[], []⟩).2 rfl
  have impossible := (h ⟨[], [1]⟩).1 yes
  cases impossible

theorem same_visible_evidence {judge : List Nat → Bool} {a b : World}
    (same : a.visible = b.visible) :
    judge a.visible = judge b.visible := congrArg judge same

#print axioms steps_le_fuel
#print axioms path_at_most_eight
#print axioms ceil_half_bound
#print axioms width_after_eight
#print axioms leaf_node_tag_distinct
#print axioms index_sequence_in_range
#print axioms successor_disjoint_ranges
#print axioms successor_binds_parent
#print axioms no_sound_complete_classifier
#print axioms same_visible_evidence
end QPA08
