import Lean

/-! QPA-07: arithmetic for independently allocated custody rows, plus the
relative subtree depth contract. A common chain view, authenticated grants,
disjoint input sets and a single selected grant per output are external
conditions for transaction-level accounting. This file does not establish them. -/
namespace QPA07

def grant (capacity preceding total : Nat) : Nat :=
  min capacity (total - preceding)

def allocate : List Nat → Nat → List Nat
  | [], _ => []
  | v :: vs, t => min v t :: allocate vs (t - min v t)

theorem grant_mono (v p s t : Nat) (h : s ≤ t) :
    grant v p s ≤ grant v p t := by
  unfold grant
  omega

theorem grant_max (v p a b : Nat) :
    max (grant v p a) (grant v p b) = grant v p (max a b) := by
  unfold grant
  omega

theorem allocate_sum (vs : List Nat) (t : Nat) :
    (allocate vs t).sum = min t vs.sum := by
  induction vs generalizing t with
  | nil => simp [allocate]
  | cons v vs ih =>
    simp only [allocate, List.sum_cons, ih]
    omega

theorem allocate_max (vs : List Nat) (a b : Nat) :
    List.zipWith max (allocate vs a) (allocate vs b) = allocate vs (max a b) := by
  induction vs generalizing a b with
  | nil => rfl
  | cons v vs ih =>
    change max (min v a) (min v b) ::
      List.zipWith max (allocate vs (a - min v a)) (allocate vs (b - min v b)) =
      min v (max a b) :: allocate vs (max a b - min v (max a b))
    rw [ih]
    have hh : max (min v a) (min v b) = min v (max a b) := by omega
    have ht : max (a - min v a) (b - min v b) = max a b - min v (max a b) := by omega
    rw [hh, ht]

inductive Bounded : List Nat → List Nat → Prop where
  | nil : Bounded [] []
  | cons {a b : Nat} {xs ys : List Nat} :
      a ≤ b → Bounded xs ys → Bounded (a :: xs) (b :: ys)

theorem bounded_sum {xs ys : List Nat} (h : Bounded xs ys) :
    xs.sum ≤ ys.sum := by
  induction h with
  | nil => simp
  | cons hab hs ih => simp only [List.sum_cons]; omega

theorem selected_budget (vs : List Nat) (a b : Nat) (chosen : List Nat)
    (h : Bounded chosen (List.zipWith max (allocate vs a) (allocate vs b))) :
    chosen.sum ≤ min (a + b) vs.sum := by
  have bound := bounded_sum h
  rw [allocate_max, allocate_sum] at bound
  omega

theorem envelope_loss (vs : List Nat) (a b : Nat) :
    (allocate vs (a + b)).sum -
      (List.zipWith max (allocate vs a) (allocate vs b)).sum =
      min (a + b) vs.sum - min (max a b) vs.sum := by
  rw [allocate_max, allocate_sum, allocate_sum]

theorem independent_grants_exceed_capacity :
    grant 6 0 4 + grant 6 0 6 > 6 := by decide

theorem cached_path_excluded (before subtree limit : Nat)
    (tooLong : limit < before + subtree) : ¬ before + subtree ≤ limit :=
  Nat.not_le_of_gt tooLong

theorem child_path_bound (before subtree limit : Nat)
    (h : before + 1 + subtree ≤ limit) : before + (subtree + 1) ≤ limit := by
  omega

#print axioms grant_mono
#print axioms grant_max
#print axioms allocate_sum
#print axioms allocate_max
#print axioms bounded_sum
#print axioms selected_budget
#print axioms envelope_loss
#print axioms independent_grants_exceed_capacity
#print axioms cached_path_excluded
#print axioms child_path_bound
end QPA07
