import Lean

/-!
QPA-05: abstract path evaluation, confirmation eligibility, authenticated
pruning and temporal cutoff. Hash is a function parameter. This is not a
parser refinement, SHA-256 proof, or Bitcoin chain-validation theorem.
-/
namespace QPA05

inductive Step where
  | hash
  | append (arg : List Nat)
  | prepend (arg : List Nat)

def applyStep (H : List Nat → List Nat) (msg : List Nat) : Step → List Nat
  | .hash => H msg
  | .append arg => msg ++ arg
  | .prepend arg => arg ++ msg

def evalPath (H : List Nat → List Nat) (msg : List Nat) : List Step → List Nat
  | [] => msg
  | s :: rest => evalPath H (applyStep H msg s) rest

theorem eval_path_append (H : List Nat → List Nat) (msg : List Nat)
    (a b : List Step) :
    evalPath H msg (a ++ b) = evalPath H (evalPath H msg a) b := by
  induction a generalizing msg with
  | nil => rfl
  | cons s rest ih => simp [evalPath, ih]

structure Observation where
  height : Nat
  message : List Nat

def Eligible (tip depth : Nat) (root : Nat → Option (List Nat))
    (a : Observation) : Prop :=
  1 ≤ depth ∧ a.height + depth ≤ tip + 1 ∧
    root a.height = some a.message ∧ a.message.length = 32

def Earliest (tip depth : Nat) (root : Nat → Option (List Nat))
    (all : List Observation) (a : Observation) : Prop :=
  a ∈ all ∧ Eligible tip depth root a ∧
    ∀ b ∈ all, Eligible tip depth root b → a.height ≤ b.height

theorem eligible_not_future {tip depth : Nat} {root : Nat → Option (List Nat)}
    {a : Observation} (h : Eligible tip depth root a) : a.height ≤ tip := by
  have hd := h.1
  have ht := h.2.1
  omega

theorem insufficient_depth_excluded {tip depth : Nat}
    {root : Nat → Option (List Nat)} {a : Observation}
    (h : tip + 1 < a.height + depth) : ¬ Eligible tip depth root a := by
  intro e
  exact Nat.not_lt_of_ge e.2.1 h

theorem earliest_height_unique {tip depth : Nat}
    {root : Nat → Option (List Nat)} {all : List Observation}
    {a b : Observation} (ha : Earliest tip depth root all a)
    (hb : Earliest tip depth root all b) : a.height = b.height :=
  Nat.le_antisymm (ha.2.2 b hb.1 hb.2.1) (hb.2.2 a ha.1 ha.2.1)

theorem selected_branch_retains_eligibility {tip depth : Nat}
    {root : Nat → Option (List Nat)} {all : List Observation}
    {a : Observation} (h : Earliest tip depth root all a) :
    Earliest tip depth root [a] a := by
  refine ⟨by simp, h.2.1, ?_⟩
  intro b hb _
  have e : b = a := by simpa using hb
  subst b
  exact Nat.le_refl _

theorem wrong_root_excluded {tip depth : Nat}
    {root : Nat → Option (List Nat)} {a : Observation}
    (different : root a.height ≠ some a.message) :
    ¬ Eligible tip depth root a :=
  fun h => different h.2.2.1

theorem same_height_reorg_excluded {tip depth : Nat}
    {oldRoot newRoot : Nat → Option (List Nat)} {a : Observation}
    (h : Eligible tip depth oldRoot a)
    (changed : newRoot a.height ≠ oldRoot a.height) :
    ¬ Eligible tip depth newRoot a := by
  intro hn
  apply changed
  exact hn.2.2.1.trans h.2.2.1.symm

theorem historical_cutoff_excludes_late_receipt
    {created compromise cutoff h : Nat} {minedAt : Nat → Nat}
    (anchoredBeforeMining : created ≤ minedAt h)
    (cut : h ≤ cutoff)
    (historicalPrefix : ∀ k, k ≤ cutoff → minedAt k ≤ compromise)
    (late : compromise < created) : False := by
  have old := historicalPrefix h cut
  omega

#print axioms eval_path_append
#print axioms eligible_not_future
#print axioms insufficient_depth_excluded
#print axioms earliest_height_unique
#print axioms selected_branch_retains_eligibility
#print axioms wrong_root_excluded
#print axioms same_height_reorg_excluded
#print axioms historical_cutoff_excludes_late_receipt
end QPA05
