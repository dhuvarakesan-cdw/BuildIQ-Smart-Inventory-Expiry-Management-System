Feature: FEAT-000 Application Foundation

  @FEAT-000 @FAC-001
  Scenario: The running preview reaches the live API
    Given the operator has started the web preview and the API
    When a client sends GET /api/health
    Then the response is HTTP 200 with only a status of "ok"
    When a user opens the overview in the preview
    Then the connection status shows "Online"

  @FEAT-000 @FAC-001
  Scenario Outline: Use the shell by keyboard in either theme
    Given the overview is open in light theme at a viewport width of <width> CSS pixels
    When the user presses Tab and activates "Skip to content"
    Then focus moves to the main content
    When the user navigates to "Products" using only the keyboard
    Then the Products heading receives focus
    And navigation and content fit without horizontal page scrolling
    When the user focuses the "Dark theme" control and activates it
    Then the control has a visible focus indicator and is announced as pressed
    And the shell uses dark theme
    When the user activates the same control again
    Then the shell returns to light theme and the control is announced as not pressed

    Examples:
      | width |
      |   375 |
      |   768 |
      |  1280 |

  @FEAT-000 @FAC-001
  Scenario Outline: The inventory filter announces an error and restores focus
    Given the overview is open with no inventory at a viewport width of <width> CSS pixels
    When the user opens "Filter inventory" with the keyboard
    Then the dialog is announced as "Filter inventory"
    And focus is on the field labeled "Product name or SKU"
    When the user enters a one-character search and activates "Apply filter" with the keyboard
    Then "Enter at least two characters." is announced and associated with the search field
    And keyboard focus remains inside the dialog while it is open
    When the user presses Escape
    Then the dialog closes and visible focus returns to "Filter inventory"

    Examples:
      | width |
      |   375 |
      |  1280 |

  @FEAT-000 @FAC-001
  Scenario: An empty inventory is distinct from an unavailable API
    Given no inventory is connected and the API is unavailable
    When the user opens the overview
    Then the inventory preview explains that no inventory has been connected yet
    And connection status shows "Offline" and announces that the API is unavailable
    When the API becomes available and the user activates "Retry" with the keyboard
    Then connection status shows "Online" while the inventory preview remains empty

  @FEAT-000 @FAC-002
  Scenario: Restore usable service on a clean host within both recovery limits
    Given an isolated clean host and an encrypted snapshot confirmed by the off-site receiver
    And the decryption key is held separately from the snapshot and the failed host
    And recorded business writes bracket the snapshot and an active user session was backed up
    When the operator starts the recovery clock at simulated host failure
    And retrieves the separate key and restores the delivered snapshot to the clean host
    Then the recovered business state matches the last write in the snapshot
    And the last recovered write is no more than one hour before the simulated failure
    And the recovery record shows that old sessions were invalidated before the service reopened
    And the operator verifies sign-in and a permitted stock posting within four hours of failure

  @FEAT-000 @FAC-002
  Scenario: Restore invalidates credentials that have not expired
    Given a recovered session in an isolated restore rehearsal with a controlled clock
    When the user opens a protected inventory view before session invalidation
    Then the old access credential succeeds
    When the operator invalidates the recovered sessions and the user retries the same view and requests renewal
    Then access and renewal are both denied even though neither credential has reached its expiry time

  @FEAT-000 @FAC-002
  Scenario: Off-host monitoring notifies the owner of downtime
    Given the independent off-host monitor and the owner's test notification channel are running
    When only the application host goes down and the next monitor poll runs
    Then the HTTPS liveness probe fails and the owner receives and acknowledges a downtime notification

  @FEAT-000 @FAC-002
  Scenario: Off-host monitoring detects stopped alert evaluations while the API is live
    Given HTTPS liveness is healthy and both backup delivery and its snapshot are fresh
    When alert evaluations stop and the last successful evaluation reaches 15 minutes of age
    Then the dedicated monitor can still read freshness and the liveness probe succeeds
    And the owner receives and acknowledges a stale alert evaluation notification

  @FEAT-000 @FAC-002
  Scenario: No completed evaluations or deliveries are reported as unknown
    Given the API is live but no alert evaluation or backup delivery has succeeded yet
    When the dedicated monitor requests GET /api/v1/ops/freshness
    Then the request succeeds and the evaluation, delivery and snapshot timestamps are all unknown

  @FEAT-000 @FAC-002
  Scenario: Off-host monitoring detects a failed delivery without advancing the last receipt
    Given HTTPS liveness and alert evaluations are healthy and there is a confirmed off-site receipt
    When a scheduled backup transfer fails and the last receipt reaches 60 minutes of age
    Then freshness still reports the previous successful receipt and snapshot, not the failed attempt
    And the owner receives and acknowledges a stale backup delivery notification

  @FEAT-000 @FAC-002
  Scenario: A recent receipt does not make an old snapshot fresh
    Given HTTPS liveness and alert evaluations are healthy and an older snapshot was recently delivered
    When the monitor polls at a snapshot age of 50 minutes
    Then the receipt is still fresh and the owner receives and acknowledges a stale snapshot notification

  @FEAT-000 @FAC-003
  Scenario: Rehearse a schema upgrade and roll back an incompatible candidate
    Given the compatible release is running in an isolated rehearsal with known stock balances
    When the operator freezes incoming writes and stops scheduled writers
    Then a new stock write is refused and the balances remain unchanged
    When the operator creates and verifies a delivered pre-upgrade backup and checks restore integrity
    And starts the candidate to apply its migration while writes remain frozen
    Then the rehearsal records that backup verification preceded the migration
    When the operator checks the quantity on hand for Breakfast tea using the candidate
    Then the read fails because the upgraded database no longer provides the quantity field the candidate expects
    When the operator reverts to the compatible application images and configuration
    And restores the pre-upgrade database into a fresh volume
    And repeats the same quantity-on-hand check
    Then the read succeeds and returns the pre-upgrade quantity
    And the restored schema and stock balances match the compatible release
    And the operator verifies the restored service before allowing writes to resume with owner approval

  @FEAT-000 @FAC-003
  Scenario: A candidate has complete release evidence and no blocking findings
    Given the candidate's evidence identifies the exact release under review
    When the owner and engineering lead review the release evidence
    Then it includes successful application builds, lint and type checks, and invariant tests
    And it includes a versioned SBOM and dependency and image scan results
    And the scans contain no unresolved High or Critical findings

  @FEAT-000 @FAC-003
  Scenario Outline: An unresolved severe finding blocks release promotion
    Given a candidate with otherwise complete passing release evidence
    When a dependency or image scan reports an unresolved <severity> finding
    Then the release is not promoted

    Examples:
      | severity |
      | High     |
      | Critical |

  @FEAT-000 @FAC-003
  Scenario Outline: Pilot expansion requires both comparable KPI targets to pass
    Given all other expansion gates have passed
    And before pilot measurement the store owner records comparable baseline samples and numeric targets for stock discrepancy and active staff effort
    And the owner records sample dates and timing rules that exclude approval waiting time
    When the owner reviews a comparable pilot sample in which <outcome>
    Then the owner <decision> pilot expansion

    Examples:
      | outcome                                     | decision  |
      | both targets pass                           | approves  |
      | only the stock discrepancy target passes   | withholds |
      | only the active staff effort target passes | withholds |
