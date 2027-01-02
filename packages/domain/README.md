
## Attendance action planning

The offline #380 transition accepts one action on one matched or unmatched step. Only explicitly enabled actions may produce an intent. Evaluate disabled and removed actions at adoption too, so that re-enabling a matching rule requires fresh confirmation. Guidance stays in the ladder and requires no work item. Production and season are stable periods. Rolling windows await a period decision. Step IDs must remain stable across edits and cannot be inferred from names or thresholds.

Supply the effective version, the authoritative match from the policy evaluator, and a strictly increasing evaluation sequence per tenant, person, ladder, step, period and action. Under that key, atomically compare the expected sequence and persist the next state and any intent together. A conflicting writer must reload and reevaluate. The unit test models this race in memory. Durable keys, authorization, database constraints, commands, events and delivery integration remain pending. Never accept source or confirmation from a client as evidence of authority.

No transition initiates delivery. Only an authorized, separate confirmation of the currently effective version can release an adoption hold while a person continues to match. At consumption recheck current grants, eligibility, contacts, preferences, suppression and all environment controls. Use the durable intent identity on retries. Corrections cannot undo previously delivered messages. None of these directory-class identifiers or timestamps carries case notes.
