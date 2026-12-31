Feature: Change request listing scope

  A review token scoped to one change request cannot enumerate or read the
  project's other change requests and stored reviews, or open a review link or
  preview for another change request. A production bootstrap token keeps full
  access.

  Scenario: An MR-scoped token lists only its own change request
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a review project with change requests "41", "42" and "43"
    When the merge request list is requested with the token for change request "42"
    Then the server accepts the request with status 200
    And the response lists only change request "42"
    When the change request list is requested with the token for change request "42"
    Then the server accepts the request with status 200
    And the response lists only change request "42"

  Scenario: A production bootstrap token lists every change request
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a review project with change requests "41", "42" and "43"
    When the merge request list is requested with a production bootstrap token
    Then the server accepts the request with status 200
    And the response lists change requests "41", "42" and "43"
    When the change request list is requested with a production bootstrap token
    Then the server accepts the request with status 200
    And the response lists change requests "41", "42" and "43"

  Scenario: Stored reviews are filtered to the token's change request
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a review project with change requests "41", "42" and "43"
    When the stored review list is requested with the token for change request "42"
    Then the server accepts the request with status 200
    And the stored reviews are only for change request "42"
    When the stored review for change request "43" is requested with the token for change request "42"
    Then the server rejects the request with status 403
    When the stored review list is requested with a production bootstrap token
    Then the server accepts the request with status 200
    And the stored reviews cover change requests "41", "42" and "43"
    When the stored review for change request "43" is requested with a production bootstrap token
    Then the server accepts the request with status 200

  Scenario: A review link and preview URL are scoped to the token's change request
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a review project with change requests "41", "42" and "43"
    When a review link is requested for change request "43" with the token for change request "42"
    Then the server rejects the request with status 403
    When a preview URL is requested for change request "43" with the token for change request "42"
    Then the server rejects the request with status 403
    When a review link is requested for change request "42" with the token for change request "42"
    Then the server accepts the request with status 200
    And the review link is for change request "42"
    When a preview URL is requested for change request "42" with the token for change request "42"
    Then the server accepts the request with status 200
    When a review link is requested for change request "43" with a production bootstrap token
    Then the server accepts the request with status 200
    And the review link is for change request "43"
    When a preview URL is requested for change request "43" with a production bootstrap token
    Then the server accepts the request with status 200
