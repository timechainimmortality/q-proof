/- Lean 4.35, Std only. Symbolic specification, not extracted TypeScript.
   Naturals stand for distinct canonical identifiers or byte strings. The setup
   fingerprint is abstracted by Setup, assuming injective encoding and binding.
   Pins, participant identities, legitimate roles, the original tree relation,
   SPV and mature OTS heights come from the verifier's fixed view. -/
import Std
namespace Taproot

structure Setup where
  network : Nat
  nonce : Nat
  commitment : Nat
  shadow : Nat
  value : Nat
  owners : List Nat
  dispute : List Nat
  threshold : Nat
  deriving DecidableEq

structure Funding where
  setup : Setup
  outpoint : Nat
  script : Nat
  deriving DecidableEq

inductive Message where
  | consent (s : Setup)
  | accept (s : Setup) (keys : List Nat)
  | funding (f : Funding)
  deriving DecidableEq

-- Domain tags are disjoint even for identical keys.
theorem contexts (s : Setup) (ks : List Nat) (f : Funding) :
    Message.consent s ≠ .accept s ks ∧ Message.accept s ks ≠ .funding f ∧
    Message.consent s ≠ .funding f := by simp

theorem setupBinding {s t : Setup} (h : Message.consent s = .consent t) :
    s = t := by injection h

theorem fundingBinding {f g : Funding} (h : Message.funding f = .funding g) :
    f.setup = g.setup ∧ f.outpoint = g.outpoint ∧ f.script = g.script := by
  cases h
  exact ⟨rfl, rfl, rfl⟩

structure View where
  network : Nat
  book : List Funding
  eligible : Setup → Prop
  cutoff : Option Nat
  stampCutoff : Option Nat
  separateChains : Bool
  setupBy : Setup → Nat
  -- A height is present only after successful verification in this view.
  included : Funding → Option Nat
  setupStamp : Setup → List Nat → Option Nat
  fundingStamp : Funding → Option Nat
  verified : Nat → Message → Prop

def overlaps (f g : Funding) : Prop :=
  f.setup.network = g.setup.network ∧ (f.outpoint = g.outpoint ∨ f.setup.nonce = g.setup.nonce)

def Eligible (s : Setup) (k : Nat) : Prop := k ∈ s.owners ∧ k ∉ s.dispute

structure Quorum (s : Setup) (ks : List Nat) : Prop where
  positive : 0 < s.threshold
  distinct : ks.Nodup
  enough : s.threshold ≤ ks.length
  authorized : ∀ k ∈ ks, Eligible s k

-- The enrollment book is locally authenticated. No peer-supplied completeness flag.
structure Recognized (v : View) (f : Funding) (ks : List Nat) : Prop where
  network : f.setup.network = v.network
  enrolled : f ∈ v.book
  unique : ∀ g ∈ v.book, overlaps f g → f = g
  once : v.book.count f = 1
  relation : v.eligible f.setup
  quorum : Quorum f.setup ks
  votes : ∀ k ∈ ks, v.verified k (.consent f.setup)
  accepted : v.verified f.setup.shadow (.accept f.setup ks)
  funded : v.verified f.setup.shadow (.funding f)
  dated : ∃ a h b c d, v.setupStamp f.setup ks = some a ∧ v.included f = some h ∧
    v.fundingStamp f = some b ∧ v.cutoff = some c ∧ v.stampCutoff = some d ∧
    a ≤ v.setupBy f.setup ∧ v.setupBy f.setup < b ∧ h ≤ c ∧ b ≤ d ∧
    (v.separateChains = false → v.setupBy f.setup < h ∧ h ≤ b ∧ c = d)

def Standing (v : View) (f : Funding) : Prop := ∃ ks, Recognized v f ks

variable {v : View} {f g : Funding} {ks : List Nat}

theorem thresholdCorrect (h : Recognized v f ks) :
    ∃ voters : List Nat, voters.Nodup ∧ voters.length = f.setup.threshold ∧
    (∀ k ∈ voters, Eligible f.setup k ∧ v.verified k (.consent f.setup)) := by
  refine ⟨ks.take f.setup.threshold, h.quorum.distinct.sublist (List.take_sublist ..), ?_, ?_⟩
  · rw [List.length_take, Nat.min_eq_left h.quorum.enough]
  · intro k hk
    have member := List.mem_of_mem_take hk
    exact ⟨h.quorum.authorized k member, h.votes k member⟩

theorem noDisputeQuorum (h : Recognized v f ks) :
    ∃ k ∈ ks, k ∉ f.setup.dispute := by
  have pos := Nat.lt_of_lt_of_le h.quorum.positive h.quorum.enough
  obtain ⟨k, hk⟩ := List.exists_mem_of_length_pos pos
  exact ⟨k, hk, (h.quorum.authorized k hk).2⟩

theorem networkSeparation (h : Standing v f) (wrong : f.setup.network ≠ v.network) : False :=
  wrong h.choose_spec.network

theorem conflictBlocks (known : g ∈ v.book) (overlap : overlaps f g) (different : f ≠ g) :
    ¬ Standing v f := fun h => different (h.choose_spec.unique g known overlap)

theorem oneContract (a : Standing v f) (b : Standing v g)
    (same : f.outpoint = g.outpoint ∨ f.setup.nonce = g.setup.nonce) : f = g := by
  exact a.choose_spec.unique g b.choose_spec.enrolled
    ⟨a.choose_spec.network.trans b.choose_spec.network.symm, same⟩

theorem reorder (book : List Funding) (perm : v.book.Perm book)
    (h : Standing v f) : Standing {v with book := book} f := by
  obtain ⟨keys, r⟩ := h
  refine ⟨keys, r.network, perm.mem_iff.mp r.enrolled, ?_, ?_, r.relation,
    r.quorum, r.votes, r.accepted, r.funded, r.dated⟩
  · exact fun g hg => r.unique g (perm.mem_iff.mpr hg)
  · exact (perm.count_eq f).symm.trans r.once

theorem noMissingEvidence (absent : v.included f = none ∨ v.fundingStamp f = none ∨
    (∀ keys, v.setupStamp f.setup keys = none) ∨ v.cutoff = none ∨ v.stampCutoff = none ∨
    ¬ v.verified f.setup.shadow (.funding f) ∨ f ∉ v.book ∨ ¬ v.eligible f.setup) :
    ¬ Standing v f := by
  rintro ⟨keys, h⟩
  obtain ⟨_, _, _, _, _, a, i, b, c, d, _⟩ := h.dated
  rcases absent with hi | hb | ha | hc | hd | hs | hn | he
  · simp [hi] at i
  · simp [hb] at b
  · simp [ha] at a
  · simp [hc] at c
  · simp [hd] at d
  · exact hs h.funded
  · exact hn h.enrolled
  · exact he h.relation

/- Explicit premises, no global axioms. Before the trusted cutoff a verified,
   dated consent under a legitimate policy key corresponds to a real approval.
   No unforgeability of ECC signatures after that cutoff is assumed. -/
structure Assumptions (v : View) (signed : Nat → Message → Prop) : Prop where
  early : ∀ s keys k a d, v.eligible s → Eligible s k → k ∈ keys →
    v.setupStamp s keys = some a → v.stampCutoff = some d → a ≤ d →
    v.verified k (.consent s) → signed k (.consent s)
  accept : ∀ s keys, v.verified s.shadow (.accept s keys) → signed s.shadow (.accept s keys)
  fund : ∀ x, v.verified x.setup.shadow (.funding x) → signed x.setup.shadow (.funding x)

theorem conditionalAuthorization {signed : Nat → Message → Prop} (trust : Assumptions v signed)
    (h : Standing v f) : ∃ keys, Quorum f.setup keys ∧
    (∀ k ∈ keys, signed k (.consent f.setup)) ∧
    signed f.setup.shadow (.accept f.setup keys) ∧ signed f.setup.shadow (.funding f) := by
  obtain ⟨keys, r⟩ := h
  obtain ⟨a, _, b, _, d, ha, _, _, _, hd, early, later, _, limit, _⟩ := r.dated
  refine ⟨keys, r.quorum, ?_, trust.accept _ _ r.accepted, trust.fund _ r.funded⟩
  intro k hk
  exact trust.early _ keys k a d r.relation (r.quorum.authorized k hk) hk ha hd
    (by omega) (r.votes k hk)

-- If fewer than threshold distinct owners approved this setup by the cutoff,
-- unlimited later ECC forgeries cannot promote it under these premises.
theorem noLatePromotion {signed : Nat → Message → Prop} (trust : Assumptions v signed)
    (insufficient : ∀ keys : List Nat, keys.Nodup →
       (∀ k ∈ keys, Eligible f.setup k ∧ signed k (.consent f.setup)) →
       keys.length < f.setup.threshold) : ¬ Standing v f := by
  intro standing
  obtain ⟨keys, q, approvals, _⟩ := conditionalAuthorization trust standing
  have short := insufficient keys q.distinct (fun k hk => ⟨q.authorized k hk, approvals k hk⟩)
  exact Nat.not_lt_of_le q.enough short

theorem sameChainOrder (r : Recognized v f ks) (same : v.separateChains = false)
    {a h b : Nat} (first : v.setupStamp f.setup ks = some a) (mid : v.included f = some h)
    (last : v.fundingStamp f = some b) : a < h ∧ h ≤ b := by
  obtain ⟨_, _, _, _, _, ha, hh, hb, _, _, bySetup, _, _, _, dates⟩ := r.dated
  obtain ⟨before, after, _⟩ := dates same
  rw [ha] at first
  rw [hh] at mid
  rw [hb] at last
  cases first
  cases mid
  cases last
  exact ⟨Nat.lt_of_le_of_lt bySetup before, after⟩

-- Constructive boundary: the same standing evidence is consistent with a
-- consensus spend by an unrelated party. Consensus is outside this relation.
theorem noSpendGuarantee (h : Standing v f) :
    ∃ spentBy : Funding → Nat, Standing v f ∧ spentBy f ≠ f.setup.shadow := by
  exact ⟨fun x => x.setup.shadow + 1, h, Nat.succ_ne_self _⟩

-- A concrete, satisfiable 2-of-3 abstract view. Proof absence after a reorg
-- is separately covered by noMissingEvidence.
private def demo : Funding := ⟨⟨1, 2, 3, 4, 5, [6, 7, 8], [9], 2⟩, 10, 11⟩
private def snapshot : View where
  network := 1
  book := [demo]
  eligible := (· = demo.setup)
  cutoff := some 16
  stampCutoff := some 16
  separateChains := false
  setupBy := fun _ => 12
  included := fun _ => some 13
  setupStamp := fun _ _ => some 12
  fundingStamp := fun _ => some 14
  verified := fun k m => (k,m) ∈ [(6, .consent demo.setup), (7, .consent demo.setup),
    (4, .accept demo.setup [6, 7]), (4, .funding demo)]

theorem attainable : Standing snapshot demo := by
  refine ⟨[6, 7], rfl, by simp [snapshot], ?_, by decide, rfl, ?_, ?_,
    by simp [snapshot, demo], by simp [snapshot, demo], ?_⟩
  · intro g hg _
    simpa [snapshot, eq_comm] using hg
  · exact ⟨by decide, by decide, by decide, by simp [demo, Eligible]⟩
  · simp [snapshot, demo]
  · exact ⟨12, 13, 14, 16, 16, rfl, rfl, rfl, rfl, rfl, by decide, by decide,
      by decide, by decide, fun _ => ⟨by decide, by decide, rfl⟩⟩
end Taproot
