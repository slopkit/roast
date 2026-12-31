Feature: Viewer and invitation sign-in pages

  The viewer sign-in popup and the invitation pages render through shared page
  helpers: the site name is escaped the same way everywhere, the pages carry
  the shared sign-in form and page shell, and failures on viewer, invitation
  and admin sign-in count towards one limit.

  Scenario: The viewer sign-in popup and invitation pages escape the site name
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a site named "A&B \"quoted\" <tag> don't" that allows the origin "https://site.example"
    When the viewer requests the sign-in popup for that site
    Then the page is wrapped in the auth page shell titled "Sign in to comment"
    And the page shows the site name escaped as "A&amp;B &quot;quoted&quot; &lt;tag&gt; don't"
    And the page shows the shared sign-in fields
    When an invitation for that site is created
    And the invitation page is opened
    Then the page is wrapped in the auth page shell titled "Join A&amp;B &quot;quoted&quot; &lt;tag&gt; don't"
    And the page shows the site name escaped as "Join A&amp;B &quot;quoted&quot; &lt;tag&gt; don't"
    And the page shows the shared sign-in fields
    When the invitation success page is opened for that site
    Then the page is wrapped in the auth page shell titled "Invitation accepted"
    And the page shows the site name escaped as "You can now comment on A&amp;B &quot;quoted&quot; &lt;tag&gt; don't"
    When the invitation page for an unknown token is opened
    Then the page is wrapped in the auth page shell titled "Invitation unavailable"

  Scenario: Failed sign-in attempts share one limit across viewer, invitation and admin sign-in
    Given the server runs with a local HTTP origin
    And an admin account exists
    And a site named "Hunt site" that allows the origin "https://site.example"
    And an invitation for that site is created
    When the viewer sign-in fails 5 times with a wrong password for the admin account
    And the admin signs in with the right password
    Then the sign-in is throttled with Retry-After and no cached response
    When the invitation sign-in is attempted with the right password
    Then the sign-in is throttled with Retry-After and no cached response

  Scenario: An invalid invitation refusal counts as a failed sign-in
    Given the server runs with a local HTTP origin
    And an admin account exists
    When the invitation sign-in for an unknown invitation is attempted 5 times with the right password
    Then each invitation sign-in is refused as invalid
    When the admin signs in with the right password
    Then the sign-in is throttled with Retry-After and no cached response
    When the invitation sign-in for an unknown invitation is attempted with the right password
    Then the sign-in is throttled with Retry-After and no cached response
