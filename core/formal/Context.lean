import Lean

/-!
Model of pure FIPS signature message framing, with a leading mode tag and a
context-length field. Nat represents byte values abstractly; actual byte
encoding, context length <= 255 and cryptographic unforgeability are separate
obligations. This proves framing injectivity for the abstract list model only.
-/
namespace QPA03

def frame (ctx msg : List Nat) : List Nat :=
  0 :: ctx.length :: (ctx ++ msg)

theorem frame_injective {c d m n : List Nat}
    (h : frame c m = frame d n) : c = d ∧ m = n := by
  have h' : c.length = d.length ∧ c ++ m = d ++ n := by
    simpa [frame] using h
  have hc : c = d := by
    have ht := congrArg (List.take c.length) h'.2
    rw [h'.1] at ht
    have hh : List.take d.length (c ++ m) = c := by
      rw [← h'.1]
      simp
    rw [hh] at ht
    simpa using ht
  subst d
  exact ⟨rfl, List.append_cancel_left h'.2⟩

theorem distinct_contexts_distinct_frames
    {c d m n : List Nat} (h : c ≠ d) :
    frame c m ≠ frame d n := by
  intro e
  exact h (frame_injective e).1

#print axioms frame_injective
#print axioms distinct_contexts_distinct_frames
end QPA03
