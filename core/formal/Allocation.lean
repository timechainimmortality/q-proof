import Lean

/-! Arithmetic model of core/src/custody.ts allocate, over nonnegative exact integers.
The refinement to JavaScript number arithmetic assumes all values and totals
are nonnegative safe integers and all sums are within Bitcoin's monetary bound.
These results are per allocation call, corresponding to one Type C link. -/
namespace QProof

def allocate : List Nat → Nat → List Nat
  | [], _ => []
  | v :: vs, t => min v t :: allocate vs (t - min v t)

def grant (v preceding total : Nat) : Nat := min v (total - preceding)

theorem grant_bound (v p t : Nat) : grant v p t ≤ v := by
  exact Nat.min_le_left _ _

theorem grant_monotone (v p s t : Nat) (h : s ≤ t) :
    grant v p s ≤ grant v p t := by
  unfold grant
  omega

theorem allocate_length (vs : List Nat) (t : Nat) :
    (allocate vs t).length = vs.length := by
  induction vs generalizing t with
  | nil => rfl
  | cons v vs ih => simp [allocate, ih]

theorem allocate_sum (vs : List Nat) (t : Nat) :
    (allocate vs t).sum = min t vs.sum := by
  induction vs generalizing t with
  | nil => simp [allocate]
  | cons v vs ih =>
    simp only [allocate, List.sum_cons, ih]
    omega

theorem allocate_step_remaining (v t : Nat) : t - min v t = t - v := by
  omega

theorem allocate_prefix (pre post : List Nat) (t : Nat) :
    allocate (pre ++ post) t =
      allocate pre t ++ allocate post (t - pre.sum) := by
  induction pre generalizing t with
  | nil => simp [allocate]
  | cons v vs ih =>
    simp only [List.cons_append, allocate, ih, List.sum_cons]
    have h : t - min v t - vs.sum = t - (v + vs.sum) := by omega
    rw [h]

theorem allocate_fee (vs : List Nat) (t inputValue : Nat)
    (h : t ≤ inputValue) : t - (allocate vs t).sum ≤ inputValue - vs.sum := by
  rw [allocate_sum]
  omega

#print axioms grant_bound
#print axioms grant_monotone
#print axioms allocate_length
#print axioms allocate_sum
#print axioms allocate_step_remaining
#print axioms allocate_prefix
#print axioms allocate_fee
end QProof
