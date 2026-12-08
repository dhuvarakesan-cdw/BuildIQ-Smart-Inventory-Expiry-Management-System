Feature: FEAT-003 Stock Ledger and Reconciliation

  @FEAT-003 @FAC-001
  Scenario: Receive dated milk from a supplier
    Given Casey is recording a delivery of 6 cartons of Whole Milk from North Market Supply
    When Casey posts the receipt for batch MILK-NEW, expiring December 20, 2026, at 2.40 per carton
    Then the movement history shows a receipt of 6 cartons for Whole Milk, batch MILK-NEW
    And that batch has 6 cartons on hand and Morgan can see the receipt cost of 2.40 per carton

  @FEAT-003 @FAC-001
  Scenario: Reject a tracked receipt with no printed expiry
    Given North Market Supply delivers 6 cartons of Whole Milk for a new batch
    When Casey sends the receipt directly to the stock movement endpoint without a printed expiry
    Then the receipt is rejected as invalid
    And no batch, ledger entry, balance, or cost layer is created for the delivery

  @FEAT-003 @FAC-001
  Scenario Outline: Record the exact batch removed from stock
    Given the stock posting time is December 8, 2026 at 12:00 UTC
    And Whole Milk has <starting> cartons on hand in batch <batch>
    When Casey records <quantity> cartons from that batch as <reason>
    Then movement history shows Casey, the posting time, <reason>, and a decrease of <quantity> cartons from <batch>
    And that batch has <remaining> cartons on hand

    Examples:
      | reason | batch        | starting | quantity | remaining |
      | Damage | MILK-EARLY   | 5        | 2        | 3         |
      | Waste  | MILK-EXPIRED | 3        | 1        | 2         |

  @FEAT-003 @FAC-001
  Scenario: Reject a removal larger than the selected batch
    Given batch MILK-EARLY has 5 cartons on hand
    When Casey tries to post damage for 6 cartons from that batch
    Then the response reports insufficient stock
    And the batch still has 5 cartons with no new movement or cost allocation

  @FEAT-003 @FAC-001
  Scenario: Competing removals cannot overspend a batch
    Given batch MILK-EARLY has 5 cartons on hand
    When two overlapping removal requests each try to remove 4 cartons from that batch
    Then exactly one removal commits and the other reports insufficient stock
    And the batch has 1 carton on hand with one outgoing ledger entry and no allocation from the rejected request

  @FEAT-003 @FAC-002
  Scenario: Accept the earliest eligible batch with the keyboard
    Given Casey is on Movements and the verified store policy leaves MILK-EARLY and MILK-LATE eligible for sale
    When Casey opens Record movement with the keyboard
    Then focus starts on the field labelled "Movement type"
    When Casey selects Sale and chooses Whole Milk in the field labelled "SKU"
    Then MILK-EARLY is suggested with its expiry and 5 cartons available
    And no batch is selected automatically
    When Casey tabs to "Use batch", presses Enter, and posts a sale of 2 cartons
    Then the sale is recorded against MILK-EARLY and MILK-LATE is unchanged

  @FEAT-003 @FAC-002
  Scenario: Override a suggested batch
    Given Casey is preparing a sale of 2 cartons of Whole Milk and MILK-EARLY is suggested
    When Casey uses the suggestion and then selects MILK-LATE in the field labelled "Batch" before posting
    Then the sale is recorded against MILK-LATE and MILK-EARLY is unchanged

  @FEAT-003 @FAC-002
  Scenario Outline: Never substitute a different batch for a blocked choice
    Given MILK-LATE can cover a sale of <quantity> cartons and <condition>
    When Casey explicitly selects <batch> and attempts that sale
    Then the sale is blocked with the reason "<reason>"
    And no sale is posted from either the selected batch or MILK-LATE

    Examples:
      | batch        | quantity | condition                                 | reason                        |
      | MILK-EARLY   | 2        | MILK-EARLY has a pending count             | A pending count locks stock   |
      | MILK-EARLY   | 6        | MILK-EARLY has only 5 cartons on hand      | Insufficient stock            |
      | MILK-EXPIRED | 1        | MILK-EXPIRED is past its printed expiry   | Expired stock cannot be sold  |

  @FEAT-003 @FAC-002
  Scenario: Store policy verification gates even undated sales
    Given the store expiry policy is unverified and Long Grain Rice has 10 bags on hand without a batch
    When Casey attempts a sale of 5 bags of Long Grain Rice
    Then the sale is blocked because the expiry policy is unverified and stock stays at 10 bags
    When the same store policy is verified and Casey retries the sale
    Then the sale posts without a batch and 5 bags remain

  @FEAT-003 @FAC-002
  Scenario Outline: Evaluate eligibility on the printed date using the store cutoff
    Given it is December 10, 2026 at 05:00 UTC and the verified New York policy expires stock at the <cutoff> of the printed date
    When Casey views Whole Milk sale suggestions
    Then the suggested batch is <batch>

    Examples:
      | cutoff | batch      |
      | start  | MILK-LATE  |
      | end    | MILK-EARLY |

  @FEAT-003 @FAC-003
  Scenario: Submit a count and see the stock snapshot and lock
    Given MILK-EARLY has 5 cartons on hand
    When Casey opens "Submit physical count" with the keyboard
    Then focus starts on the field labelled "SKU"
    When Casey selects Whole Milk and MILK-EARLY and enters 3 in "Observed quantity"
    And Casey activates "Submit count" with the keyboard
    Then count history shows 5 recorded, 3 observed, a variance of -2, and a pending lock
    And stock remains at 5 cartons and focus returns to "Submit physical count"

  @FEAT-003 @FAC-003
  Scenario Outline: The pending count blocks writes only for its own batch
    Given both batches of Whole Milk have stock and only MILK-EARLY has a pending count
    When Casey attempts to post a <movement> for 2 cartons against each batch
    Then the MILK-EARLY posting is blocked by the count without any stock or ledger change
    And the MILK-LATE posting succeeds

    Examples:
      | movement       |
      | receipt        |
      | sale           |
      | damage removal |
      | opening entry  |

  @FEAT-003 @FAC-003
  Scenario Outline: A count snapshot and overlapping sale follow commit order
    Given MILK-EARLY has 5 cartons and Casey observes 2 cartons in a physical count
    When a sale of 2 cartons and that count submission overlap, with the <first> committing first
    Then the pending count records <recorded> cartons, 2 observed, and a variance of <variance>
    And the sale <sale outcome> and the locked batch has <recorded> cartons on hand

    Examples:
      | first | recorded | variance | sale outcome               |
      | sale  | 3        | -1       | is recorded                |
      | count | 5        | -3       | is blocked without effects |

  @FEAT-003 @FAC-004
  Scenario Outline: Approve a nonzero count exactly once
    Given Casey has submitted a pending count of 3 cartons against 5 recorded for MILK-EARLY
    When <reviewer> approves the count at 12:15 UTC on December 8, 2026
    And attempts to approve it again as a new decision
    Then count history retains <reviewer> and the original decision time
    And the second decision is rejected and exactly one linked adjustment brings stock down to 3 cartons
    And the batch lock is released and Casey can retry a previously blocked sale of 2 cartons from MILK-EARLY

    Examples:
      | reviewer                  |
      | Morgan, the owner         |
      | Riley, the current backup |

  @FEAT-003 @FAC-004
  Scenario: Approve a count with no variance without creating a movement
    Given Casey has submitted a pending count of 5 cartons against 5 recorded for MILK-EARLY
    When Morgan approves the count at 12:15 UTC on December 8, 2026
    Then the count records Morgan and the decision time and releases the batch lock
    And no stock adjustment is linked and the batch remains at 5 cartons

  @FEAT-003 @FAC-004
  Scenario: Reject a count and release its lock without adjusting stock
    Given Casey has submitted a pending count of 3 cartons against 5 recorded for MILK-EARLY
    When Riley, the current backup, rejects the count at 12:15 UTC on December 8, 2026
    Then count history shows Rejected with Riley and the decision time
    And the lock is released, no adjustment is recorded, and all 5 cartons remain on hand

  @FEAT-003 @FAC-004
  Scenario Outline: Direct count decision requests require current authority
    Given MILK-EARLY has a pending count and <actor> is signed in
    When that person sends a direct REST request to approve the count
    Then the request is forbidden
    And the count stays pending, the batch stays locked, and no stock adjustment is posted

    Examples:
      | actor                                               |
      | Casey, a staff member                               |
      | Riley, whose backup access was revoked after sign-in |

  @FEAT-003 @FAC-005
  Scenario: Replay a committed receipt but reject a changed payload using the same key
    Given Casey has posted a receipt of 6 cartons for MILK-NEW at 2.40 per carton
    When Casey resends the identical receipt with its original request key
    Then the response returns the original movement, posting time, and resulting balance
    When Casey sends a receipt for 7 cartons with that same request key
    Then the response reports a request conflict
    And the batch still has 6 cartons and only the original receipt and cost layer exist

  @FEAT-003 @FAC-005
  Scenario: Roll back an outgoing movement partway through cost allocation
    Given Long Grain Rice has 4 older bags at 1.10 each and 6 newer bags at 1.40 each
    When Casey posts a sale of 5 bags and an injected storage failure interrupts the second cost layer update
    Then the operator sees the failed request and the ledger, 10 bag balance, and both cost layers remain unchanged
    And no allocation or count lock is left by the failed sale
    When Casey retries the same sale after the fault is cleared
    Then the sale commits once, consuming 4 older bags and 1 newer bag

  @FEAT-003 @FAC-005
  Scenario: Roll back a count decision before its changes can commit
    Given MILK-EARLY has 5 cartons and a pending count of 3 cartons
    When Morgan approves the count and an injected storage failure interrupts the decision write after the adjustment is posted
    Then the operator sees the failed request, with no linked adjustment or changes to the ledger, balance, or cost layers
    And the count is still pending and the batch remains locked
    When Morgan retries the same decision after the fault is cleared
    Then one adjustment of -2 cartons commits and the count lock is released
