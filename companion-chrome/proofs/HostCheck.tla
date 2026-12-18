---------------------------- MODULE HostCheck ----------------------------
(* The web app served by several hosts that check each other. One host M is
   malicious; the others are honest and serve the published build. Time runs in
   epochs; in each epoch the other hosts fetch M's build once and compare it
   with the published fingerprint.
   ANON: checks arrive by VPN or Tor and look like ordinary visitors, so M
         serves whatever it serves to everyone in that epoch.
   VETO: the running copy can refuse an update that two other hosts do not
         serve (true of an installed extension or app; not of a web app, whose
         browser fetches the new code itself). *)
EXTENDS Naturals
CONSTANTS ANON, VETO, EPOCHS
VARIABLES epoch, mode, ran, ranBadNow, checked, flagged
vars == <<epoch, mode, ran, ranBadNow, checked, flagged>>

Init == /\ epoch = 0 /\ mode \in {"good", "bad"} /\ ran = "good"
        /\ ranBadNow = FALSE /\ checked = FALSE /\ flagged = FALSE

\* what M serves to a request of a given kind this epoch
Serve(kind) == IF ANON THEN {mode} ELSE {"good", "bad"}

UserUpdate == \E v \in Serve("user") :
                /\ IF VETO /\ v = "bad"
                     THEN UNCHANGED <<ran, ranBadNow>>       \* other hosts disagree: refused
                     ELSE /\ ran' = v
                          /\ ranBadNow' = (ranBadNow \/ v = "bad")
                /\ UNCHANGED <<epoch, mode, checked, flagged>>

Check == /\ ~checked
         /\ \E v \in Serve("check") :
               /\ checked' = TRUE
               /\ flagged' = (flagged \/ v = "bad")
         /\ UNCHANGED <<epoch, mode, ran, ranBadNow>>

NewEpoch == /\ checked /\ epoch < EPOCHS
            /\ epoch' = epoch + 1
            /\ mode' \in {"good", "bad"}
            /\ checked' = FALSE /\ ranBadNow' = FALSE
            /\ UNCHANGED <<ran, flagged>>

Next == UserUpdate \/ Check \/ NewEpoch
Spec == Init /\ [][Next]_vars

NoBadRun == ran = "good"
\* by the end of an epoch's check, any bad build served to a user that epoch is flagged
BadServeFlagged == (checked /\ ranBadNow) => flagged
=============================================================================
