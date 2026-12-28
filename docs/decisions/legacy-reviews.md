# Outstanding reviews at the ADR-020 transition

[#200](https://github.com/tactus-project/tactus/issues/200) preserves existing reviews and their findings. This inventory records the former queue through [84997d9](https://github.com/tactus-project/tactus/commit/84997d9902be31d0efffe66e51b09d62a5f0a5fb). The old process covered first-parent changes after `be5b922d89eecb472c74c506380a9bcf75392562`. The [former queue calculation](https://github.com/tactus-project/tactus/blob/84997d9902be31d0efffe66e51b09d62a5f0a5fb/scripts/deep-review.ts) includes PRs without review labels.

| Remaining work at transition | PRs in merge order within each group |
| --- | --- |
| Operator follow-up (`operator-interview`) | #170, #171, #174, #175, #179, #176, #181, #182, #183, #186, #184, #188 |
| Independent review and operator follow-up (`deep-review`) | #192, #193, #194, #196, #264 |
| Independent review and operator follow-up (unlabeled) | #198, #177, #202, #201, #204, #214, #252, #251, #261, #276, #282, #283, #285, #288, #290, #293, #289, #295, #298, #287, #297, #299, #304, #308, #302, #301, #307, #305, #303 |

For any changes between this snapshot and the first parent of the PR retiring the queue, include changes to [formerly owned paths](https://github.com/tactus-project/tactus/blob/84997d9902be31d0efffe66e51b09d62a5f0a5fb/.github/CODEOWNERS), changes whose PR or linked issue had `sensitive-data`, and any hand-labeled reviews. The transition PR itself and later work use ADR-020 independent review before merge.

Check the merged PR and linked issues for later evidence. After independent review, record any unresolved findings and retain operator follow-up. Only the operator can complete the historical review (`deep-reviewed`). A completed review does not discharge an outstanding finding. Resolve release-safety findings under #2 before importing real data (#83). The count of historical reviews alone does not determine import readiness.
