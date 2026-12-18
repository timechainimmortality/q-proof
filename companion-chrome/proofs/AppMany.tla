---------------------------- MODULE AppMany ----------------------------
(* Wider scope: several coins, background checks on several coins at once, refresh racing
   the user, and the extension being stopped at any moment (Chrome's MV3 can end it; a phone
   can kill the app). Memory is lost on a stop; storage keeps the last saved coin list. *)
EXTENDS Naturals

CONSTANTS Coins, Digests

VARIABLES open,      \* words entered, coin list in memory
          mem,       \* in memory: [coin -> [r: digest or 0, s: stamped, k: check]]
          disk,      \* the sealed coin list in storage, same shape
          infl,      \* background checks running: [coin -> digest or 0]
          latest     \* ghost: the last commitment whose finishCoin returned, per coin

vars == <<open, mem, disk, infl, latest>>
Empty == [r |-> 0, s |-> FALSE, k |-> "none"]

Init == /\ open = FALSE /\ mem = [x \in Coins |-> Empty] /\ disk = [x \in Coins |-> Empty]
        /\ infl = [x \in Coins |-> 0] /\ latest = [x \in Coins |-> 0]

Save == disk' = mem

Unlock == ~open /\ open' = TRUE /\ mem' = disk /\ UNCHANGED <<disk, infl, latest>>
Lock   == open /\ open' = FALSE /\ mem' = [x \in Coins |-> Empty] /\ infl' = [x \in Coins |-> 0]
          /\ UNCHANGED <<disk, latest>>
Stop   == open' = FALSE /\ mem' = [x \in Coins |-> Empty] /\ infl' = [x \in Coins |-> 0]
          /\ UNCHANGED <<disk, latest>>

(* finishCoin: change memory, then await saveCoins; finishCoin returns only after the save *)
Finish(x, d) == /\ open /\ d # 0
  /\ mem' = [mem EXCEPT ![x] = (IF d # mem[x].r THEN [r |-> d, s |-> FALSE, k |-> "none"] ELSE [@ EXCEPT !.r = d])]
  /\ disk' = mem' /\ latest' = [latest EXCEPT ![x] = d]
  /\ UNCHANGED <<open, infl>>

(* stamp: attach the timestamp to the commitment it was made for, then save *)
Stamp(x) == /\ open /\ mem[x].r # 0 /\ ~mem[x].s
  /\ mem' = [mem EXCEPT ![x].s = TRUE] /\ disk' = mem' /\ UNCHANGED <<open, infl, latest>>

CheckStart(x) == /\ open /\ mem[x].r # 0 /\ mem[x].s /\ infl[x] = 0
  /\ infl' = [infl EXCEPT ![x] = mem[x].r] /\ UNCHANGED <<open, mem, disk, latest>>

(* verdict applied in memory only if the coin still holds the checked commitment *)
CheckOK(x) == /\ open /\ infl[x] # 0 /\ infl' = [infl EXCEPT ![x] = 0]
  /\ mem' = (IF infl[x] = mem[x].r /\ mem[x].s THEN [mem EXCEPT ![x].k = "confirmed"] ELSE mem)
  /\ UNCHANGED <<open, disk, latest>>
CheckFail(x) == /\ open /\ infl[x] # 0 /\ infl' = [infl EXCEPT ![x] = 0]
  /\ mem' = (IF mem[x].k = "confirmed" THEN [mem EXCEPT ![x].k = "unchecked"] ELSE mem)
  /\ UNCHANGED <<open, disk, latest>>

(* end of refresh: save the whole list *)
RefreshSave == open /\ Save /\ UNCHANGED <<open, mem, infl, latest>>

Next == Unlock \/ Lock \/ Stop \/ RefreshSave
        \/ \E x \in Coins : Stamp(x) \/ CheckStart(x) \/ CheckOK(x) \/ CheckFail(x)
        \/ \E y \in Coins, d \in Digests : Finish(y, d)
Spec == Init /\ [][Next]_vars

Good(v) == /\ (v.k = "confirmed" => (v.r # 0 /\ v.s))
           /\ (v.s => v.r # 0)

(* In memory and in storage, a confirmed check always belongs to a timestamped commitment *)
MemGood  == \A x \in Coins : Good(mem[x])
DiskGood == \A x \in Coins : Good(disk[x])
(* A signed commitment survives a stop: storage always holds the last one finishCoin returned *)
SignedSurvives == \A x \in Coins : disk[x].r = latest[x]
(* While open, memory holds the last signed commitment *)
MemCurrent == open => \A x \in Coins : mem[x].r = latest[x]
=========================================================================
