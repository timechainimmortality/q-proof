---------------------------- MODULE AppCoin ----------------------------
(* The coin rules as built in companion-chrome/app.js (shared by the extension and web app),
   with the timestamp check running in the background while the user keeps working.
   A check starts on the commitment held at that moment and returns later; meanwhile the
   user may sign again (a new commitment), the coin may be spent, or the app may lock. *)
EXTENDS Naturals, FiniteSets

CONSTANTS Digests          \* possible commitment fingerprints, e.g. {1, 2}

VARIABLES unlocked,        \* words entered and coin list open
          receipt,         \* digest of the current commitment, or 0 for none
          stamped,         \* the current commitment has a timestamp proof
          check,           \* "none" | "unchecked" | "confirmed"
          spent,
          inflight         \* digest a background check is working on, or 0

vars == <<unlocked, receipt, stamped, check, spent, inflight>>

Mark == IF spent THEN "spent"
        ELSE IF receipt = 0 THEN "none"
        ELSE IF check = "confirmed" /\ stamped THEN "verified"
        ELSE IF stamped THEN "checking"
        ELSE "pending"

Init == unlocked = FALSE /\ receipt = 0 /\ stamped = FALSE /\ check = "none" /\ spent = FALSE /\ inflight = 0

Unlock == ~unlocked /\ unlocked' = TRUE /\ UNCHANGED <<receipt, stamped, check, spent, inflight>>
Lock   == unlocked /\ unlocked' = FALSE /\ UNCHANGED <<receipt, stamped, check, spent, inflight>>

(* finishCoin: a different commitment drops the old timestamp and check *)
Finish(d) == /\ unlocked /\ ~spent /\ d # 0
             /\ receipt' = d
             /\ IF d # receipt THEN stamped' = FALSE /\ check' = "none" ELSE UNCHANGED <<stamped, check>>
             /\ UNCHANGED <<unlocked, spent, inflight>>

(* stamp: the timestamp is attached only to the commitment it was made for *)
Stamp == /\ unlocked /\ receipt # 0 /\ ~stamped /\ stamped' = TRUE
         /\ UNCHANGED <<unlocked, receipt, check, spent, inflight>>

CheckStart == /\ unlocked /\ receipt # 0 /\ stamped /\ inflight = 0 /\ inflight' = receipt
              /\ UNCHANGED <<unlocked, receipt, stamped, check, spent>>

(* checkCoin success: applied only if the commitment is still the one checked *)
CheckOK == /\ inflight # 0 /\ inflight' = 0
           /\ IF inflight = receipt /\ stamped THEN check' = "confirmed" ELSE UNCHANGED check
           /\ UNCHANGED <<unlocked, receipt, stamped, spent>>

(* checkCoin failure: a confirmed check is withdrawn *)
CheckFail == /\ inflight # 0 /\ inflight' = 0
             /\ check' = IF check = "confirmed" THEN "unchecked" ELSE check
             /\ UNCHANGED <<unlocked, receipt, stamped, spent>>

Spend == ~spent /\ spent' = TRUE /\ UNCHANGED <<unlocked, receipt, stamped, check, inflight>>

Next == Unlock \/ Lock \/ (\E d \in Digests : Finish(d)) \/ Stamp \/ CheckStart \/ CheckOK \/ CheckFail \/ Spend

Spec == Init /\ [][Next]_vars

TypeOK == /\ unlocked \in BOOLEAN /\ receipt \in Digests \cup {0} /\ stamped \in BOOLEAN
          /\ check \in {"none", "unchecked", "confirmed"} /\ spent \in BOOLEAN /\ inflight \in Digests \cup {0}

(* A1: verified only for an unspent coin whose current commitment was checked and confirmed *)
VerifiedNeedsConfirmed == Mark = "verified" => (~spent /\ receipt # 0 /\ stamped /\ check = "confirmed")

(* A2: no commitment, no protected mark *)
NoReceiptNotProtected == receipt = 0 => Mark \notin {"pending", "checking", "verified"}

(* A3, with the race: a confirmed check always belongs to a timestamped current commitment,
   even if the user signed again while a check was running *)
ConfirmedIsCurrent == check = "confirmed" => (receipt # 0 /\ stamped)

(* A timestamp never outlives the commitment it was made for *)
StampNeedsReceipt == stamped => receipt # 0
=========================================================================
