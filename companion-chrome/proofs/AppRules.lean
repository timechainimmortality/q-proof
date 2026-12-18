/-
  Q-Proof shared app (extension, web app, phone wrappers): the rules the screens rely on,
  modelled from companion-chrome/app.js and proved in Lean 4 (core only, no Mathlib).

  Part A: coin marks as built (coinStatus, finishCoin, checkCoin, refresh).
  Part B: lock and unlock as built.
  Part C: hot and cold keys, the design David approved (cold by default; hot only after the
          typed sentence; back to cold only after a confirm; only hot coins keep a key).
          The code for Part C is not written yet; these theorems are its specification.
-/

namespace QProof

/-! ## Part A: coin marks -/

inductive Check | none | unchecked | confirmed | failed
  deriving DecidableEq, Repr

structure Coin where
  spent       : Bool
  receipt     : Bool            -- a finished commitment (signature checked by the engine)
  digest      : Nat             -- fingerprint of the commitment
  anchoredAt  : Option Nat      -- lowest Bitcoin height in the timestamp proof
  anchorCheck : Check           -- result of checking the proof against validated headers
  checkedAt   : Option Nat
  funded      : Bool            -- funding transaction confirmed
  deriving Repr

inductive Mark | none | unconfirmed | pending | checking | verified | spent
  deriving DecidableEq, Repr

/-- `coinStatus` in app.js, line for line. -/
def status (c : Coin) : Mark :=
  if c.spent then .spent
  else if !c.receipt then (if c.funded then .none else .unconfirmed)
  else if c.anchorCheck = .confirmed ∧ (c.checkedAt.orElse (fun _ => c.anchoredAt)).isSome then .verified
  else if c.anchoredAt.isSome then .checking
  else .pending

/-- A1. "Verified" only for an unspent coin with a receipt whose timestamp was checked and confirmed. -/
theorem verified_needs_everything (c : Coin) (h : status c = .verified) :
    c.spent = false ∧ c.receipt = true ∧ c.anchorCheck = .confirmed := by
  unfold status at h
  cases hs : c.spent <;> cases hr : c.receipt <;> cases hf : c.funded <;> simp [hs, hr, hf] at h ⊢
  all_goals
    by_cases ha : c.anchorCheck = .confirmed
    · exact ha
    · simp [ha] at h; split at h <;> simp at h

/-- A2. No receipt: the screen never says pending, checking or verified (never "protected"). -/
theorem no_receipt_not_protected (c : Coin) (h : c.receipt = false) :
    status c ≠ .pending ∧ status c ≠ .checking ∧ status c ≠ .verified := by
  unfold status
  by_cases hs : c.spent <;> simp [hs, h] <;> by_cases hf : c.funded <;> simp [hf]

/-- `finishCoin`: a new signature. A different commitment drops the old timestamp and check. -/
def finish (c : Coin) (d : Nat) : Coin :=
  if c.digest ≠ d then { c with receipt := true, digest := d, anchoredAt := none, anchorCheck := .none, checkedAt := none }
  else { c with receipt := true, digest := d }

/-- A3. A changed commitment is never shown as verified or checking until it is timestamped and checked again. -/
theorem new_commitment_starts_pending (c : Coin) (d : Nat) (h : c.digest ≠ d) (hs : c.spent = false) :
    status (finish c d) = .pending := by
  simp [finish, h, status, hs]

/-- `checkCoin` on failure (no heights, server error, engine says not ok): withdraw a confirmed check. -/
def withdraw (c : Coin) : Coin :=
  if c.anchorCheck = .confirmed then { c with anchorCheck := .unchecked } else c

/-- A4. After a failed check the coin is not verified. -/
theorem failed_check_not_verified (c : Coin) : status (withdraw c) ≠ .verified := by
  intro h
  have := (verified_needs_everything _ h).2.2
  unfold withdraw at this
  by_cases hc : c.anchorCheck = .confirmed <;> simp [hc] at this

/-- `checkCoin` on success: the engine's verdict is stored only for the receipt that was checked. -/
def accept (c : Coin) (checkedReceiptDigest : Nat) (v : Check) (at_ : Option Nat) : Coin :=
  if c.digest = checkedReceiptDigest then { c with anchorCheck := v, checkedAt := at_ } else c

/-- A5. A verdict for one commitment never makes a different commitment verified. -/
theorem stale_verdict_ignored (c : Coin) (d : Nat) (v : Check) (a : Option Nat) (h : c.digest ≠ d) :
    accept c d v a = c := by simp [accept, h]

/-- A6. A spent coin always shows as spent, whatever else is stored. -/
theorem spent_shows_spent (c : Coin) (h : c.spent = true) : status c = .spent := by simp [status, h]

/-- `asOpened` in app.js: on opening a stored list, a confirmed check counts as not yet checked. -/
def asOpened (c : Coin) : Coin :=
  if c.anchorCheck = .confirmed then { c with anchorCheck := .unchecked } else c

/-- A7. Nothing is shown as verified straight after opening: "verified" needs a check made in this session. -/
theorem opened_not_verified (c : Coin) : status (asOpened c) ≠ .verified := by
  intro h
  have := (verified_needs_everything _ h).2.2
  unfold asOpened at this
  by_cases hc : c.anchorCheck = .confirmed <;> simp [hc] at this

/-! ## Part B: lock and unlock -/

structure Session where
  seed     : Option Nat     -- the 24 words, as the seed, in memory only
  coinsKey : Option Nat
  coins    : List Coin

def lock (_ : Session) : Session := { seed := none, coinsKey := none, coins := [] }

/-- B1. Locking leaves no seed, no coins key and no coins in memory. -/
theorem lock_clears (s : Session) :
    (lock s).seed = none ∧ (lock s).coinsKey = none ∧ (lock s).coins = [] := ⟨rfl, rfl, rfl⟩

/-- `unlock`: the words are checked against the stored identity, the coin list is opened, and only
    then is the seed kept. Any failing step leaves the session as it was. -/
def unlock (s : Session) (seed key : Nat) (identityOk : Bool) (opened : Option (List Coin)) : Session :=
  if identityOk then
    match opened with
    | some cs => { seed := some seed, coinsKey := some key, coins := cs }
    | none    => s
  else s

/-- B2. An unlock that fails at any step changes nothing: a locked app stays locked. -/
theorem failed_unlock_stays_locked (s : Session) (seed key : Nat) (ok : Bool) (o : Option (List Coin))
    (hfail : ok = false ∨ o = none) : unlock s seed key ok o = s := by
  rcases hfail with h | h
  · simp [unlock, h]
  · simp only [unlock, h]; split <;> rfl

/-- B3. Whenever the seed is held, the coins key is held too (the app is fully open or fully locked). -/
def consistent (s : Session) : Prop := s.seed.isSome → s.coinsKey.isSome

theorem lock_consistent (s : Session) : consistent (lock s) := by simp [consistent, lock]

theorem unlock_consistent (s : Session) (seed key : Nat) (ok : Bool) (o : Option (List Coin))
    (h : consistent s) : consistent (unlock s seed key ok o) := by
  unfold unlock consistent
  split
  · split
    · simp
    · exact h
  · exact h

/-! ## Part C: hot and cold keys (specification for the code still to be written) -/

inductive Temp | cold | hot
  deriving DecidableEq, Repr

structure KeyState where
  temp      : Temp
  storedKey : Bool          -- a per-coin shadow key kept on this device

/-- The sentence the user must type, exactly, to make a coin hot. -/
def sentence : String := "I accept the risk of keeping this key here"

/-- A coin's key state when it is first protected. -/
def fresh : KeyState := { temp := .cold, storedKey := false }

inductive Act
  | makeHot (typed : String)
  | makeCold (confirmed : Bool)
  | other

def step (k : KeyState) : Act → KeyState
  | .makeHot typed      => if typed = sentence then { temp := .hot, storedKey := true } else k
  | .makeCold confirmed => if confirmed then { temp := .cold, storedKey := false } else k
  | .other              => k

/-- Invariant: a key is kept on the device exactly when the coin is hot. -/
def inv (k : KeyState) : Prop := k.storedKey = true ↔ k.temp = .hot

/-- C1. Coins start cold, with no key on the device. -/
theorem fresh_is_cold : fresh.temp = .cold ∧ fresh.storedKey = false := ⟨rfl, rfl⟩

theorem fresh_inv : inv fresh := by simp [inv, fresh]

/-- C2. Every step keeps the invariant: only hot coins keep a key. -/
theorem step_inv (k : KeyState) (a : Act) (h : inv k) : inv (step k a) := by
  cases a with
  | makeHot t => simp only [step]; split <;> simp_all [inv]
  | makeCold c => simp only [step]; split <;> simp_all [inv]
  | other => exact h

/-- Any sequence of actions. -/
def run (k : KeyState) : List Act → KeyState
  | [] => k
  | a :: as => run (step k a) as

theorem run_inv (k : KeyState) (as : List Act) (h : inv k) : inv (run k as) := by
  induction as generalizing k with
  | nil => exact h
  | cons a as ih => exact ih _ (step_inv k a h)

/-- C3. From a fresh coin, after any actions at all, a key is stored only if the coin is hot. -/
theorem only_hot_keys_stored (as : List Act) : (run fresh as).storedKey = true → (run fresh as).temp = .hot :=
  (run_inv fresh as fresh_inv).1

/-- C4. A cold coin becomes hot only through the exact typed sentence. -/
theorem hot_needs_sentence (k : KeyState) (a : Act) (hc : k.temp = .cold) (hh : (step k a).temp = .hot) :
    a = .makeHot sentence := by
  cases a with
  | makeHot t => simp only [step] at hh; split at hh <;> simp_all
  | makeCold c => simp only [step] at hh; split at hh <;> simp_all
  | other => simp_all [step]

/-- C5. A hot coin becomes cold only after a confirm. -/
theorem cold_needs_confirm (k : KeyState) (a : Act) (hh : k.temp = .hot) (hc : (step k a).temp = .cold) :
    a = .makeCold true := by
  cases a with
  | makeHot t => simp only [step] at hc; split at hc <;> simp_all
  | makeCold c => simp only [step] at hc; split at hc <;> simp_all
  | other => simp_all [step]

/-! ## Part D: the screens say only what is true

  `coinStatus(c, ctx)` in app.js, line for line, with what the window is doing: the lookup choice
  and whether a refresh pass is running. Every coin status line on every screen comes from it
  (proofs/claims_test.mjs holds the code to that). Each mark below is a claim, and each theorem
  says the claim is true whenever the mark is shown. -/

inductive Lookup | off | own | pub
  deriving DecidableEq, Repr

structure Ctx where
  lookup     : Lookup
  refreshing : Bool
  deriving Repr

inductive Shown | none | unconfirmed | pending | checking | notChecked | unchecked | verified | spent
  deriving DecidableEq, Repr

def shown (c : Coin) (x : Ctx) : Shown :=
  if c.spent then .spent
  else if !c.receipt then (if !c.funded ∧ x.lookup ≠ .off then .unconfirmed else .none)
  else if c.anchorCheck = .confirmed ∧ (c.checkedAt.orElse (fun _ => c.anchoredAt)).isSome then .verified
  else if c.anchoredAt.isSome then
    (if x.lookup = .off then .unchecked else if x.refreshing then .checking else .notChecked)
  else .pending

/-- D1. "Checking…" only while a check is really running: a refresh pass, coin lookups on,
    on an unspent coin with a timestamped receipt. (a tester's test 10, item 1, and the offline case.) -/
theorem checking_is_running (c : Coin) (x : Ctx) (h : shown c x = .checking) :
    x.refreshing = true ∧ x.lookup ≠ .off ∧ c.spent = false ∧ c.receipt = true ∧ c.anchoredAt.isSome := by
  unfold shown at h
  split at h <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> simp_all

/-- D2. "Not checked (coin lookups off)" only when coin lookups really are off. -/
theorem unchecked_means_off (c : Coin) (x : Ctx) (h : shown c x = .unchecked) : x.lookup = .off := by
  unfold shown at h
  split at h <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> simp_all

/-- D3. "Timestamp found, not checked yet" only when lookups are on and no check is running. -/
theorem notChecked_means_idle (c : Coin) (x : Ctx) (h : shown c x = .notChecked) :
    x.refreshing = false ∧ x.lookup ≠ .off := by
  unfold shown at h
  split at h <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> simp_all

/-- D4. "Waiting for first confirmation" only when lookups are on and the funding isn't confirmed. -/
theorem unconfirmed_means_looked (c : Coin) (x : Ctx) (h : shown c x = .unconfirmed) :
    x.lookup ≠ .off ∧ c.funded = false ∧ c.receipt = false := by
  unfold shown at h
  split at h <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> simp_all

/-- D5. "Protected" only for an unspent coin with a receipt whose timestamp check came back confirmed,
    whatever the lookup choice and whatever is running. -/
theorem protected_is_true (c : Coin) (x : Ctx) (h : shown c x = .verified) :
    c.spent = false ∧ c.receipt = true ∧ c.anchorCheck = .confirmed := by
  unfold shown at h
  split at h <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> simp_all

/-- D6. With lookups on, the screens' marks refine the proved Part A marks: the three "timestamped"
    marks are Part A's `checking`, split by what is running; everything else is the same. -/
def base : Shown → Mark
  | .none => .none | .unconfirmed => .unconfirmed | .pending => .pending | .checking => .checking
  | .notChecked => .checking | .unchecked => .checking | .verified => .verified | .spent => .spent

theorem refines_partA (c : Coin) (x : Ctx) (ho : x.lookup ≠ .off) : base (shown c x) = status c := by
  unfold shown status
  by_cases hs : c.spent <;> simp only [hs, if_true, if_false, Bool.false_eq_true]
  · rfl
  by_cases hr : c.receipt <;> simp only [hr, Bool.not_true, Bool.not_false, Bool.false_eq_true, if_true, if_false]
  · split <;> (try rfl)
    split <;> (try rfl)
    cases x.refreshing <;> rfl
  · cases hf : c.funded <;> simp [ho, base]

/-- The last protect screen. `mine` is what this window signed and saved; `stored` is the list as it
    now stands (another window may have saved a newer signature for the same coin since). -/
def replacedHere (mine stored : Nat → Option Nat) (ids : List Nat) : List Nat :=
  ids.filter fun i => (mine i).isSome && stored i != mine i

/-- D7. A coin this window signed is reported as kept only if its own signature is what is stored. -/
theorem kept_only_if_stored (mine stored : Nat → Option Nat) (ids : List Nat) (i d : Nat)
    (hm : mine i = some d) (hi : i ∈ ids) (hk : i ∉ replacedHere mine stored ids) : stored i = some d := by
  unfold replacedHere at hk
  by_cases hne : stored i = some d
  · exact hne
  · exfalso; apply hk
    simp only [List.mem_filter]
    refine ⟨hi, ?_⟩
    simp [hm, hne]

/-- D8. A coin reported as signed in another window really holds a different signature now. -/
theorem replaced_is_true (mine stored : Nat → Option Nat) (ids : List Nat) (i : Nat)
    (h : i ∈ replacedHere mine stored ids) : (mine i).isSome ∧ stored i ≠ mine i := by
  unfold replacedHere at h
  simp only [List.mem_filter] at h
  obtain ⟨_, h2⟩ := h
  simp at h2; exact ⟨by simp [h2.1], h2.2⟩

/-! ## Part E: settings saved from several windows, and success messages

  `saveSettings` in app.js: a window writes only the settings it changed since it last read them
  (`settingsBase`), and keeps every other setting as stored, so one window's save never undoes
  another's (a tester's test 10, item 3). Settings are modelled as a map from setting to value. -/

def mergeSettings (disk mine base : Nat → Nat) : Nat → Nat :=
  fun k => if mine k = base k then disk k else mine k

/-- E1. A setting this window didn't change keeps whatever is stored (another window's change survives). -/
theorem other_window_kept (disk mine base : Nat → Nat) (k : Nat) (h : mine k = base k) :
    mergeSettings disk mine base k = disk k := by simp [mergeSettings, h]

/-- E2. A setting this window changed is the one written. -/
theorem own_change_written (disk mine base : Nat → Nat) (k : Nat) (h : mine k ≠ base k) :
    mergeSettings disk mine base k = mine k := by simp [mergeSettings, h]

/-- E3. Two windows changing different settings, saving one after the other, both changes stand. -/
theorem both_changes_stand (disk0 a b : Nat → Nat) (ka kb : Nat) (hne : ka ≠ kb)
    (ha : ∀ k, k ≠ ka → a k = disk0 k) (hb : ∀ k, k ≠ kb → b k = disk0 k) :
    let d1 := mergeSettings disk0 a disk0
    let d2 := mergeSettings d1 b disk0
    d2 ka = a ka ∧ d2 kb = b kb := by
  simp only [mergeSettings]
  constructor
  · have hbk : b ka = disk0 ka := hb ka hne
    simp [hbk]
    by_cases h : a ka = disk0 ka <;> simp [h]
  · by_cases h : b kb = disk0 kb
    · have hak : a kb = disk0 kb := ha kb (Ne.symm hne)
      simp [h, hak]
    · simp [h]

/-- The "which receipts are in a saved file" record: a save adds, and never removes. -/
def addSaved (stored mine : List Nat) : List Nat := stored ++ mine.filter (fun x => x ∉ stored)

/-- E4. After a save, every receipt either window recorded as saved is still recorded. -/
theorem saved_only_grows (stored mine : List Nat) (x : Nat) (h : x ∈ stored ∨ x ∈ mine) :
    x ∈ addSaved stored mine := by
  unfold addSaved
  rcases h with h | h
  · exact List.mem_append_left _ h
  · by_cases hs : x ∈ stored
    · exact List.mem_append_left _ hs
    · exact List.mem_append_right _ (List.mem_filter.mpr ⟨h, by simp [hs]⟩)

/-- `confirmThen` in ui.js: a success message is shown only if its claim holds of what is stored. -/
def confirmMsg (claimHolds : Bool) (msg fallback : String) : String := if claimHolds then msg else fallback

/-- E5. Whenever the success message is shown (and differs from the fallback), its claim held. -/
theorem success_only_if_true (b : Bool) (msg fb : String) (hd : msg ≠ fb) (h : confirmMsg b msg fb = msg) :
    b = true := by
  cases b <;> simp_all [confirmMsg]

end QProof
