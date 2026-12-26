@production @smoke
Feature: Production demo and signup lockdown

  Scenario: The sample demo serves no live review token in production
    When I request the sample config
    Then the sample config carries no review token
    And a review request without a token is refused

  Scenario: Public signup is refused in production
    When I try to sign up with a new account
    Then the signup is refused as disabled
    And the admin configuration reports signup disabled

  Scenario: A demo account works in the demo and opens nothing else
    When I sign up for the demo
    Then I am signed in to the demo by name
    And the demo account cannot read, create or claim a project
    And I can delete the demo account
