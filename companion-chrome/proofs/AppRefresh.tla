---------------------------- MODULE AppRefresh ----------------------------
(* Wider scope: refresh() runs over the coin list with network calls in between,
   while the user can sign again (finishCoin) or lock. Refresh reads a coin, awaits the
   chain, then writes back. WriteBackWhole models the code as it was (whole coin written
   back); WriteBackFields models the correction (only funding height and spent-by). *)
EXTENDS Naturals

CONSTANTS Digests, Whole      \* Whole = TRUE: old code; FALSE: corrected code

VARIABLES receipt, stamped, check, funded, \* the coin in memory
          snap, has,                       \* refresh's copy, and whether it holds one
          latest                           \* the last commitment the user signed (ghost)

vars == <<receipt, stamped, check, funded, snap, has, latest>>

Init == receipt = 0 /\ stamped = FALSE /\ check = "none" /\ funded = FALSE /\ snap = [r |-> 0, s |-> FALSE, c |-> "none"] /\ has = FALSE /\ latest = 0

Finish(d) == /\ d # 0 /\ receipt' = d /\ latest' = d
             /\ IF d # receipt THEN stamped' = FALSE /\ check' = "none" ELSE UNCHANGED <<stamped, check>>
             /\ UNCHANGED <<funded, snap, has>>
Stamp     == receipt # 0 /\ ~stamped /\ stamped' = TRUE /\ UNCHANGED <<receipt, check, funded, snap, has, latest>>
CheckOK   == receipt # 0 /\ stamped /\ check' = "confirmed" /\ UNCHANGED <<receipt, stamped, funded, snap, has, latest>>

RefreshRead == ~has /\ has' = TRUE /\ snap' = [r |-> receipt, s |-> stamped, c |-> check]
               /\ UNCHANGED <<receipt, stamped, check, funded, latest>>

RefreshWrite == /\ has /\ has' = FALSE /\ UNCHANGED snap /\ funded' = TRUE /\ UNCHANGED latest
                /\ IF Whole
                     THEN receipt' = snap.r /\ stamped' = snap.s /\ check' = snap.c
                     ELSE UNCHANGED <<receipt, stamped, check>>

Next == (\E d \in Digests : Finish(d)) \/ Stamp \/ CheckOK \/ RefreshRead \/ RefreshWrite
Spec == Init /\ [][Next]_vars

(* The user's newest signature is never lost *)
NewestKept == receipt = latest
=========================================================================
