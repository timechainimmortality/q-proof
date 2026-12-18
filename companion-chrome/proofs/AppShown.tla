---------------------------- MODULE AppShown ----------------------------
(* Two or more windows protect the same coin at the same moment (a tester's test 10, item 2).
   Each window keeps its own copy, saves under one lock with a merge by version (saveCoins), and
   learns of other windows' saves through a change notice that arrives later (pullCoins).
   The last protect screen is drawn from the window's copy: "kept" if the stored signature is the
   one this window signed, "elsewhere" if another window's signature replaced it (replacedHere).
   Every signature is new (a fresh digest), as in the app. *)
EXTENDS Naturals

CONSTANTS Windows, MaxT

VARIABLES mem,      \* mem[w] = [r |-> digest, t |-> version] : this window's copy of the coin
          disk,     \* the stored record
          clock,    \* versions, and fresh digests
          mine,     \* mine[w]: digest this window signed and saw saved (0: none)
          screen,   \* screen[w] \in {"none", "kept", "elsewhere"}: the last protect screen
          notice    \* notice[w]: a change notice from another window's save is on its way to w

vars == <<mem, disk, clock, mine, screen, notice>>
Zero == [r |-> 0, t |-> 0]
Pick(a, b) == IF a.t > b.t THEN a ELSE b
Draw(w, m, my) == IF my = 0 THEN "none" ELSE IF m.r = my THEN "kept" ELSE "elsewhere"

Init == /\ mem = [w \in Windows |-> Zero] /\ disk = Zero /\ clock = 0
        /\ mine = [w \in Windows |-> 0] /\ screen = [w \in Windows |-> "none"]
        /\ notice = [w \in Windows |-> FALSE]

(* a save from w under the lock: read, merge, write; every other window gets a notice *)
Written(w, m) == /\ disk' = Pick(m, disk)
                 /\ notice' = [v \in Windows |-> IF v = w THEN notice[w] ELSE TRUE]

(* finishCoin: sign, save, then check the written list; "saved" only if this signature was kept *)
Finish(w) == /\ clock < MaxT /\ clock' = clock + 1
             /\ LET m == [r |-> clock + 1, t |-> clock + 1]
                    stored == Pick(m, disk)
                    my == IF stored.r = m.r THEN m.r ELSE mine[w]
                IN /\ Written(w, m)
                   /\ mem' = [mem EXCEPT ![w] = stored]
                   /\ mine' = [mine EXCEPT ![w] = my]
                   /\ screen' = [screen EXCEPT ![w] = Draw(w, stored, my)]

(* any other save from w (a refresh pass, a timestamp), with whatever w holds *)
Save(w) == /\ Written(w, mem[w])
           /\ mem' = [mem EXCEPT ![w] = Pick(mem[w], disk)]
           /\ screen' = [screen EXCEPT ![w] = Draw(w, Pick(mem[w], disk), mine[w])]
           /\ UNCHANGED <<clock, mine>>

(* a change notice arrives: the window merges what is stored and redraws *)
Pull(w) == /\ notice[w]
           /\ mem' = [mem EXCEPT ![w] = Pick(mem[w], disk)]
           /\ screen' = [screen EXCEPT ![w] = Draw(w, Pick(mem[w], disk), mine[w])]
           /\ notice' = [notice EXCEPT ![w] = FALSE]
           /\ UNCHANGED <<disk, clock, mine>>

Next == \E w \in Windows : Finish(w) \/ Save(w) \/ Pull(w)
Spec == Init /\ [][Next]_vars

(* "Protected in another window" is always true: the stored signature is not this window's *)
ElsewhereTrue == \A w \in Windows : screen[w] = "elsewhere" => disk.r # mine[w]
(* "Signature saved" is true, or a change notice that will redraw it is already on its way *)
KeptTrueOrNoticeComing == \A w \in Windows : screen[w] = "kept" => (disk.r = mine[w] \/ notice[w])
(* a window that has drawn its copy since the last save from elsewhere is exactly right *)
KeptTrueWhenCurrent == \A w \in Windows : (screen[w] = "kept" /\ ~notice[w]) => disk.r = mine[w]
=========================================================================
