# Progress

Production evidence from attached logs: room 24020256 inning 4 failed Lottery SEAT_NET with FINANCE_REJECTED. The attempted cashApply release in that same failed transaction was not committed. Later carry-in on that same room failed locally because the authoritative carry still existed but the recovered seat had no in-memory member binding.

Lottery settleSeatNetLocked still applied CanFundSeatNet although the temporary normal-pool bypass was enabled. It now honors AssumePoolSufficient. Same-table seat recovery now rebinds the authoritative carry without debiting the wallet again. Different-table carry ownership remains rejected.

Niuniu, Zjh and Sss expose native history readers and call shared finishHandStats at settlement. Reports are staged for delivery after authoritative settlement commits. A failed SEAT_NET therefore also prevented its report from being delivered. Independent ES indexing failures are a separate failure path.

Validation: npm run typecheck passed. Focused wallet/niuniu/zjh/sss tests passed 144/144. Lottery dao/unified Go tests passed. No production deployment was performed.
