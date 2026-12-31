Feature: Site comment authentication

  A site only lets people who belong to it comment, resolve and reopen threads.
  A page is only registered with the site's own token, and a viewer token
  signed for another site is refused.

  Scenario: A site token registers a page and any other token is refused
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a site that allows only the origin "https://site.example"
    When the site registers the page "/p/hello" with its site token
    Then the server accepts the request with status 200
    When the site registers the page "/p/hello" with another site's token
    Then the server rejects the request with status 401
    When the site registers the page "/p/hello" without a token
    Then the server rejects the request with status 401

  Scenario: A site member comments, resolves and reopens, and a visitor cannot
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a site that allows only the origin "https://site.example"
    When the site owner signs in to comment
    And the site owner asks the site who they are
    Then the server accepts the request with status 200
    And the site reports the user as its admin
    When a visitor without a token asks the site who they are
    Then the server rejects the request with status 401
    When the site owner posts the comment "Hello from the site" on the page "/p/hello"
    Then the server accepts the request with status 200
    When a visitor without a token posts the comment "Not signed in" on the page "/p/hello"
    Then the server rejects the request with status 401
    When the site owner resolves the thread
    Then the server accepts the request with status 200
    And the thread is resolved
    When a visitor without a token resolves the thread
    Then the server rejects the request with status 401
    When the site owner reopens the thread
    Then the server accepts the request with status 200
    And the thread is open
    When a visitor without a token reopens the thread
    Then the server rejects the request with status 401

  Scenario: A viewer token for another site is refused
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a site that allows only the origin "https://site.example"
    And another site that allows only the origin "https://other.example"
    When the site owner signs in to comment
    And the other site signs the admin in to comment
    And the site owner posts the comment "Thread to guard" on the page "/p/hello"
    Then the server accepts the request with status 200
    When the other site's viewer posts a comment on the first site
    Then the server rejects the request with status 401
    When the other site's viewer resolves the thread on the first site
    Then the server rejects the request with status 401

  Scenario: A site owner attaches an uploaded image to a comment
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a site that allows only the origin "https://site.example"
    When the site owner signs in to comment
    And the site owner uploads a PNG image to the site
    Then the server accepts the request with status 201
    When the site owner posts a comment with the uploaded image on the page "/p/hello"
    Then the server accepts the request with status 200
    And the comment carries the uploaded image
    When a visitor requests the uploaded image
    Then the uploaded image is served back as a PNG with the same bytes

  Scenario: A removed member's viewer token is refused
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a site that allows only the origin "https://site.example"
    And a second user who is not yet a member
    When the admin invites the second user to the site as a commenter
    And the second user signs in to comment
    And the second user posts the comment "Hello from a member" on the page "/p/hello"
    Then the server accepts the request with status 200
    When the admin removes the second user from the site
    And the second user posts the comment "Hello again" on the page "/p/hello"
    Then the server rejects the request with status 403
    When the second user resolves the thread
    Then the server rejects the request with status 403
