Feature: Review API origin policy

  A review token is only usable from origins its project allows, and the
  server's own public origin, so a token pasted into another site's page does
  not work.

  Scenario: A review token is refused from an origin its project does not allow
    Given a review project that allows the site origin "https://site.example"
    When a browser at "https://evil.example" preflights saving drafts
    Then the server rejects the request with status 403
    And the response carries no Access-Control-Allow-Origin header
    When a browser at "https://evil.example" lists reviews with that project's token
    Then the server rejects the request with status 403
    And the response carries no Access-Control-Allow-Origin header

  Scenario: A listed site origin and the public origin are reflected
    Given a review project that allows the site origin "https://site.example"
    When a browser at "https://site.example" lists reviews with that project's token
    Then the server accepts the request with status 200
    And the Access-Control-Allow-Origin header is "https://site.example"
    When a browser at the public origin lists reviews with that project's token
    Then the server accepts the request with status 200
    And the Access-Control-Allow-Origin header is the public origin

  Scenario: A path-selected site route keeps its own site origin allow list
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a site that allows only the origin "https://quickpage.example"
    When a browser at "https://elsewhere.example" reads the threads of that site
    Then the server rejects the request with status 403
    And the response carries no Access-Control-Allow-Origin header
    When a browser at "https://quickpage.example" reads the threads of that site
    Then the server accepts the request with status 200
    And the Access-Control-Allow-Origin header is "https://quickpage.example"

  Scenario: A newly created project with no allowed origins only answers the public origin
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a review project created through the admin API
    When a browser at "https://evil.example" lists reviews with that project's token
    Then the server rejects the request with status 403
    And the response carries no Access-Control-Allow-Origin header
    When a browser at the public origin lists reviews with that project's token
    Then the server accepts the request with status 200
    And the Access-Control-Allow-Origin header is the public origin
    When a client without an Origin header lists reviews with that project's token
    Then the server accepts the request with status 200

  Scenario: The review shell on the public origin saves a draft for a newly created project
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a review project created through the admin API
    When a browser at the public origin saves a draft with that project's token
    Then the server accepts the request with status 200
    And the Access-Control-Allow-Origin header is the public origin
    And the saved draft contains the comment "Draft saved from the review shell"

  Scenario: A wildcard project reflects an arbitrary origin
    Given a review project that allows every origin
    When a browser at "https://anywhere.example" lists reviews with that project's token
    Then the server accepts the request with status 200
    And the Access-Control-Allow-Origin header is "https://anywhere.example"
