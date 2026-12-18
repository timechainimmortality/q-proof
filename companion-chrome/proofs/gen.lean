import AppRules
open QProof
def checks : List Check := [.none, .unchecked, .confirmed, .failed]
def opts : List (Option Nat) := [none, some 5]
def bools : List Bool := [false, true]
def markName : Mark → String
  | .none => "none" | .unconfirmed => "unconfirmed" | .pending => "pending"
  | .checking => "checking" | .verified => "verified" | .spent => "spent"
def checkName : Check → String
  | .none => "none" | .unchecked => "unchecked" | .confirmed => "confirmed" | .failed => "failed"
def optS : Option Nat → String | none => "null" | some n => toString n
def partA : IO Unit := do
  for s in bools do for r in bools do for f in bools do for k in checks do for a in opts do for ch in [none, some 7] do
    let c : Coin := { spent := s, receipt := r, digest := 1, anchoredAt := a, anchorCheck := k, checkedAt := ch, funded := f }
    IO.println s!"{s},{r},{f},{checkName k},{optS a},{optS ch},{markName (status c)}"

def shownName : Shown → String
  | .none => "none" | .unconfirmed => "unconfirmed" | .pending => "pending" | .checking => "checking"
  | .notChecked => "notChecked" | .unchecked => "unchecked" | .verified => "verified" | .spent => "spent"
def lookName : Lookup → String | .off => "none" | .own => "own" | .pub => "public"
/-- Part D cases: every coin case, for every lookup choice, with and without a refresh running. -/
def shownCases : IO Unit := do
  for s in bools do for r in bools do for f in bools do for k in checks do for a in opts do for ch in [none, some 7] do
  for l in [Lookup.off, .own, .pub] do for rf in bools do
    let c : Coin := { spent := s, receipt := r, digest := 1, anchoredAt := a, anchorCheck := k, checkedAt := ch, funded := f }
    IO.println s!"{s},{r},{f},{checkName k},{optS a},{optS ch},{lookName l},{rf},{shownName (shown c ⟨l, rf⟩)}"
def main (args : List String) : IO Unit := if args == ["shown"] then shownCases else partA
