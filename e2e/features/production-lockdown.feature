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
