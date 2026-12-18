---------------------------- MODULE AppTabs ----------------------------
(* Several windows (tabs, the extension popup, the web app) share one stored coin list.
   Each window holds its own copy in memory and saves the whole list. Merge = TRUE models the
   correction in saveCoins (one lock across windows; read, merge record by record by version,
   write); Merge = FALSE models the old code (write this window's copy over whatever is stored). *)
EXTENDS Naturals

CONSTANTS Windows, Digests, Merge, MaxT

VARIABLES mem,      \* mem[w] = [r |-> commitment, t |-> version time] for one coin
          disk,     \* the stored record
          clock,    \* global time for versions
          latest    \* ghost: commitment of the most recent finishCoin that returned

vars == <<mem, disk, clock, latest>>
Zero == [r |-> 0, t |-> 0]

Init == mem = [w \in Windows |-> Zero] /\ disk = Zero /\ clock = 0 /\ latest = 0

Newer(a, b) == a.t > b.t
Pick(a, b) == IF Newer(a, b) THEN a ELSE b

WriteFrom(w, m) == IF Merge THEN disk' = Pick(m, disk) /\ mem' = [mem EXCEPT ![w] = Pick(m, disk)]
                   ELSE disk' = m /\ mem' = [mem EXCEPT ![w] = m]

(* a window loads or pulls what is stored (unlock, or another window's change notice) *)
Pull(w) == mem' = [mem EXCEPT ![w] = IF Merge THEN Pick(mem[w], disk) ELSE disk] /\ UNCHANGED <<disk, clock, latest>>

(* finishCoin in window w: change memory, save, return; the save is atomic under the lock *)
Finish(w, d) == /\ clock < MaxT /\ clock' = clock + 1
                /\ LET m == [r |-> d, t |-> clock + 1] IN WriteFrom(w, m)
                /\ latest' = d

(* any other save from window w, e.g. the end of a refresh pass, with whatever w holds *)
Save(w) == WriteFrom(w, mem[w]) /\ UNCHANGED <<clock, latest>>

Next == \E w \in Windows : Pull(w) \/ Save(w) \/ (\E d \in Digests : Finish(w, d))
Spec == Init /\ [][Next]_vars

(* the stored list always holds the commitment of the most recent finishCoin that returned *)
SignedSurvives == disk.r = latest
=========================================================================
