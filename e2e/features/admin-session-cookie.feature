Feature: Admin session cookie

  A browser only sends the admin session over HTTPS when the server's public
  origin is HTTPS, and local HTTP development still keeps a session.

  Scenario: Signing in marks the session cookie Secure when the public origin is HTTPS
    Given the server is configured with an HTTPS public origin
    And an admin account exists
    When the admin signs in
    Then the session cookie is marked Secure, HttpOnly, SameSite=Lax and Path=/
    When the admin signs out
    Then the clearing cookie has the same attributes
    When a viewer signs in through the site login
    Then the session cookie is marked Secure, HttpOnly, SameSite=Lax and Path=/

  Scenario: Local HTTP development keeps the admin signed in without Secure
    Given the server runs with a local HTTP origin
    And an admin account exists
    When the admin signs in
    Then the session cookie is not marked Secure
    And the admin is still signed in on the next request
    When the admin signs out
    Then the clearing cookie is not marked Secure
