import Lean

/-! QPA-09. A successful root decision is modeled by a fixed effective
candidate universe of signature-valid observations. Eligibility of each
observation, policy admission and completion of bounded evaluation are
explicit premises. This is a contract model, not a TypeScript refinement. -/
namespace QPA09

def Stands (V U : Nat → Nat → Prop) (cut funding : Option Nat)
    (k h : Nat) : Prop :=
  ∃ c f, cut = some c ∧ funding = some f ∧ V k h ∧
    (∀ t, V k t → h ≤ t) ∧ h ≤ c ∧ f ≤ c ∧
    (∀ j t, j ≠ k → V j t → h < t) ∧
    (∀ j t, j ≠ k → U j t → h < t)

theorem same_universe_unique {V U : Nat → Nat → Prop}
    {cut funding : Option Nat} {a b h g : Nat}
    (ha : Stands V U cut funding a h)
    (hb : Stands V U cut funding b g) : a = b := by
  obtain ⟨c, f, hc, hf, hv, hm, ht, hfund, hr, hu⟩ := ha
  obtain ⟨d, e, hd, he, gv, gm, gt, gfund, gr, gu⟩ := hb
  by_cases ne : a = b
  · exact ne
  · have x := hr b g (Ne.symm ne) gv
    have y := gr a h ne hv
    exact False.elim (by omega : False)

theorem historical_cutoff_no_takeover {V U : Nat → Nat → Prop}
    {cut funding : Option Nat} {compromise k h c : Nat}
    (hc : cut = some c) (old : c ≤ compromise)
    (late : ∀ t, V k t → compromise < t) :
    ¬ Stands V U cut funding k h := by
  rintro ⟨d, f, hd, hf, hv, hm, ht, hfund, hr, hu⟩
  have same : c = d := Option.some.inj (hc.symm.trans hd)
  have newer := late h hv
  omega

theorem visible_earlier_owner_no_takeover {V U : Nat → Nat → Prop}
    {cut funding : Option Nat} {owner rival h g : Nat}
    (distinct : owner ≠ rival) (seen : V owner h) (earlier : h ≤ g) :
    ¬ Stands V U cut funding rival g := by
  rintro ⟨c, f, hc, hf, hv, hm, ht, hfund, hr, hu⟩
  have x := hr owner h distinct seen
  omega

theorem unresolved_earlier_owner_blocks {V U : Nat → Nat → Prop}
    {cut funding : Option Nat} {owner rival h g : Nat}
    (distinct : owner ≠ rival) (seen : U owner h) (earlier : h ≤ g) :
    ¬ Stands V U cut funding rival g := by
  rintro ⟨c, f, hc, hf, hv, hm, ht, hfund, hr, hu⟩
  have x := hu owner h distinct seen
  omega

theorem owner_stands_given_all_guards {V U : Nat → Nat → Prop}
    {k h c f : Nat}
    (verified : V k h)
    (least : ∀ t, V k t → h ≤ t)
    (cut : h ≤ c) (fund : f ≤ c)
    (rivals : ∀ j t, j ≠ k → V j t → h < t)
    (unresolved : ∀ j t, j ≠ k → U j t → h < t) :
    Stands V U (some c) (some f) k h :=
  ⟨c, f, rfl, rfl, verified, least, cut, fund, rivals, unresolved⟩

theorem missing_cutoff_excluded {V U : Nat → Nat → Prop}
    {funding : Option Nat} {k h : Nat} :
    ¬ Stands V U none funding k h := by
  rintro ⟨c, f, hc, _⟩
  cases hc

theorem different_effective_views_can_disagree :
    Stands (fun k h => k = 1 ∧ h = 2) (fun _ _ => False)
      (some 5) (some 1) 1 2 ∧
    Stands (fun k h => k = 2 ∧ h = 4) (fun _ _ => False)
      (some 5) (some 1) 2 4 := by
  constructor
  · refine owner_stands_given_all_guards ⟨rfl, rfl⟩ ?_ (by decide) (by decide) ?_ ?_
    · intro t ht
      rw [ht.2]
      exact Nat.le_refl _
    · intro j t ne ht
      exact False.elim (ne ht.1)
    · intro j t _ impossible
      exact False.elim impossible
  · refine owner_stands_given_all_guards ⟨rfl, rfl⟩ ?_ (by decide) (by decide) ?_ ?_
    · intro t ht
      rw [ht.2]
      exact Nat.le_refl _
    · intro j t ne ht
      exact False.elim (ne ht.1)
    · intro j t _ impossible
      exact False.elim impossible

/-! Positive output grants need positive predecessor evidence. This local
arithmetic lemma is independent of the authenticity of those predecessors. -/
theorem positive_grant_requires_positive_total {v p t : Nat}
    (h : 0 < min v (t - p)) : 0 < t := by omega

theorem positive_sum_has_positive_input (xs : List Nat) (h : 0 < xs.sum) :
    ∃ x ∈ xs, 0 < x := by
  induction xs with
  | nil => simp at h
  | cons x xs ih =>
    simp only [List.sum_cons] at h
    by_cases hp : 0 < x
    · exact ⟨x, by simp, hp⟩
    · have hs : 0 < xs.sum := by omega
      obtain ⟨y, hy, hpos⟩ := ih hs
      exact ⟨y, by simp [hy], hpos⟩

inductive OriginPath (root : Nat → Prop) (edge : Nat → Nat → Prop) : Nat → Prop
  | base {v : Nat} : root v → OriginPath root edge v
  | extend {v u : Nat} : edge v u → OriginPath root edge u → OriginPath root edge v

/-! Each edge represents a verified signature, recipient match and sufficient
confirmation; root represents a positive eligible receipt. The local step
hypothesis is the obligation on the actual evaluator. Rank is well-founded. -/
theorem positive_lineage {positive root : Nat → Prop}
    {edge : Nat → Nat → Prop} {rank : Nat → Nat}
    (step : ∀ v, positive v → root v ∨
      ∃ u, positive u ∧ rank u < rank v ∧ edge v u) :
    ∀ bound v, rank v ≤ bound → positive v → OriginPath root edge v := by
  intro bound
  induction bound with
  | zero =>
    intro v h hp
    rcases step v hp with hr | ⟨u, hu, hd, he⟩
    · exact OriginPath.base hr
    · omega
  | succ bound ih =>
    intro v h hp
    rcases step v hp with hr | ⟨u, hu, hd, he⟩
    · exact OriginPath.base hr
    · exact OriginPath.extend he (ih u (by omega) hu)

#print axioms same_universe_unique
#print axioms historical_cutoff_no_takeover
#print axioms visible_earlier_owner_no_takeover
#print axioms unresolved_earlier_owner_blocks
#print axioms owner_stands_given_all_guards
#print axioms missing_cutoff_excluded
#print axioms different_effective_views_can_disagree
#print axioms positive_grant_requires_positive_total
#print axioms positive_sum_has_positive_input
#print axioms positive_lineage
end QPA09
