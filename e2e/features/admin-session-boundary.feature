Feature: Admin API session boundary

  Admin API routes that need a session reject a caller without one, while the
  public admin routes and the invitation pages keep answering without a session.

  Scenario: Session-protected admin routes reject a visitor without an admin session
    Given the server runs with a local HTTP origin
    When a visitor without an admin session calls each protected admin route
    Then every protected admin route answers Unauthorized

  Scenario: Public admin routes and invitation pages answer without an admin session
    Given the server runs with a local HTTP origin
    When a visitor without an admin session calls the public admin routes
    Then the public admin routes answer without a session
    And the invitation pages answer without a session
    And an unknown admin route or a wrong method still answers Unauthorized
