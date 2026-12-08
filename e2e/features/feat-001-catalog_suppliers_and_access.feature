Feature: FEAT-001 Catalog, Suppliers, and Access

  @FEAT-001 @FAC-001
  Scenario: Maintain and find catalog entries
    Given Morgan is signed in as the owner and the Pantry category already contains Oat Crackers
    When Morgan adds the Loose Tea category and creates Breakfast Tea in it with SKU TEA-102
    And Morgan renames Loose Tea to Tea Blends and changes the product name to Morning Tea
    Then searching by name for "Morning Tea" finds the edited product
    And searching separately by SKU for "TEA-102" finds the same product
    When Morgan clears the search and filters by Tea Blends and Active
    Then Morning Tea appears and Oat Crackers does not
    When Morgan switches the status filter to Inactive
    Then Morning Tea no longer appears

  @FEAT-001 @FAC-001
  Scenario: Deactivate a product without losing its history
    Given Morgan is signed in as the owner and Earl Grey Tea has a posted receipt and stock movement
    When Morgan confirms deactivation of Earl Grey Tea
    Then Earl Grey Tea appears as Inactive and is excluded by the Active filter
    And its original stock movement and North Market Supply purchase remain linked and unchanged

  @FEAT-001 @FAC-001
  Scenario: Reject a duplicate SKU on the product form
    Given Morgan is signed in as the owner and Earl Grey Tea already uses SKU TEA-101
    When Morgan tries to add Breakfast Tea using SKU TEA-101
    Then the SKU field explains that the SKU already exists
    And the original product is unchanged and no second product is saved

  @FEAT-001 @FAC-002
  Scenario: Edit a supplier without changing products or posted receipts
    Given Morgan is signed in as the owner
    And North Market Supply posted a receipt for Earl Grey Tea on November 2, 2026 at 09:00 UTC
    And Riverside Wholesale posted a receipt for Oat Crackers on November 2, 2026 at 10:00 UTC
    When Morgan opens the purchases for North Market Supply
    Then the Earl Grey Tea receipt appears with its original reference, quantity, unit cost and posting time
    And the Riverside Wholesale receipt does not appear
    When Morgan edits North Market Supply's contact to "Taylor at dispatch" and address to "40 Market Lane"
    Then the supplier shows the updated contact and address
    And Earl Grey Tea still lists North Market Supply as its preferred supplier
    And North Market Supply's purchase history still shows only the same unaltered receipt

  @FEAT-001 @FAC-003
  Scenario Outline: Direct requests cannot bypass management restrictions
    Given the catalog, supplier receipts and user accounts exist
    And the requester is <requester>
    When the requester directly asks the API to list users, suppliers and North Market Supply purchases
    And the requester directly tries to create a product, rename a category, edit a supplier and change the backup designation
    Then each request is denied with <status> and no protected records are returned
    And no product, category, supplier or backup designation changes

    Examples:
      | requester                                    | status           |
      | signed out                                   | 401 Unauthorized |
      | Casey, signed in as inventory staff          | 403 Forbidden    |
      | Riley, signed in as the backup approver      | 403 Forbidden    |

  @FEAT-001 @FAC-003
  Scenario: Inventory staff can submit a count but cannot resolve it
    Given Casey is signed in as inventory staff and Oat Crackers has no pending count
    When Casey submits an observed count of 9 packs of Oat Crackers
    Then the count is accepted as pending
    When Casey tries to approve that count
    Then the request is forbidden and the count remains pending without a stock adjustment

  @FEAT-001 @FAC-003
  Scenario: Backup revocation takes effect before the old access token expires
    Given Riley signs in as the designated backup approver with pending counts for Earl Grey Tea and Oat Crackers
    When Riley approves the Earl Grey Tea count
    Then that count is resolved
    When Morgan revokes Riley's backup designation
    And Riley tries to approve the Oat Crackers count with the same still-unexpired access token
    Then the request is forbidden and the Oat Crackers count remains pending without a stock adjustment

  @FEAT-001 @FAC-004
  Scenario: Sign-in issues secure cookies and a write requires CSRF proof
    Given Morgan has an enabled owner account and opens sign-in over HTTPS
    When Morgan signs in with valid credentials
    Then the access and renewal cookies are Secure, HttpOnly and SameSite Strict
    And Morgan can open the authenticated session without credentials being exposed in the response body
    When Morgan submits a valid category create request with the session cookies but without CSRF proof
    Then the request is forbidden and the category is not created

  @FEAT-001 @FAC-004
  Scenario: The server rejects the original access token at five minutes
    Given Morgan signs in at noon UTC on November 3, 2026
    When Morgan presents the original access token four minutes and 59 seconds after sign-in
    Then the session request succeeds
    When Morgan presents the same token exactly five minutes after sign-in without renewing
    Then the server rejects it as unauthorized

  @FEAT-001 @FAC-004
  Scenario: A disabled account cannot renew an existing session
    Given Dana signs in while the account is enabled
    And Morgan disables Dana before the renewal credential expires
    When Dana requests renewal with the existing renewal cookie and valid CSRF proof
    Then renewal is unauthorized and no new session cookies are issued

  @FEAT-001 @FAC-004
  Scenario: Renewal reflects the current role and approval authority
    Given Morgan signs in as owner and Riley is the designated backup
    And an operator transfers ownership from Morgan to Casey in the controlled test environment
    When Morgan renews the existing session with valid CSRF proof
    Then the new session identifies Morgan as staff without user management or count approval authority
    And the renewed access cookie cannot be used to list users

  @FEAT-001 @FAC-004
  Scenario: Sign-in throttles known and unknown usernames without disclosing existence
    Given the sign-in limit is two attempts per username within one minute
    When two failed attempts are made for Casey's username and two for an unregistered username within that minute
    Then all failed attempts have the same generic unauthorized status and message
    When another incorrect attempt is made for each username within the same minute
    Then both attempts receive the same generic rate-limit status and message
    And neither response confirms whether the account exists or starts a session

  @FEAT-001 @FAC-005
  Scenario: Owner operates management screens with a keyboard
    Given Morgan is signed in as the owner
    When Morgan uses only the keyboard to open Catalog and choose Add product
    Then focus is visible on Product name and the form fields have accessible labels including SKU and Category
    When Morgan submits otherwise valid product details with the existing Earl Grey Tea SKU
    Then the error is associated with SKU and focus moves to that field
    When Morgan closes the form with Escape
    Then focus returns to Add product
    When Morgan opens the deactivation confirmation for Earl Grey Tea and cancels by keyboard
    Then focus returns to the deactivation control and Earl Grey Tea remains active
    When Morgan navigates by keyboard to Suppliers and opens the editor for North Market Supply
    Then Supplier name, Contact and Address have accessible labels and the editor receives focus
    When Morgan closes the editor and navigates by keyboard to Users & permissions
    And Morgan opens the account editor for Casey
    Then Display name, Username, New password and Account status have accessible labels and the editor receives focus
    When Morgan closes the account editor and chooses to designate Casey as backup
    Then a focused confirmation dialog explains the change before it is saved
    When Morgan confirms the change by keyboard
    Then Casey is shown as the backup approver and Riley is no longer designated

  @FEAT-001 @FAC-005
  Scenario Outline: Staff and backup see only permitted navigation and product fields
    Given <employee> is signed in as <role>
    When the employee explores the workspace and searches for Earl Grey Tea in the product picker
    Then the picker shows the product name, SKU and unit without purchase price, selling price or supplier details
    And Catalog, Suppliers and Users & permissions management links are absent
    When the employee tries to open any of those management pages directly
    Then the management page and its private fields are not displayed

    Examples:
      | employee | role                |
      | Casey    | inventory staff     |
      | Riley    | the backup approver |
