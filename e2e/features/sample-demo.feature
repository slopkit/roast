@development
Feature: Sample demo and admin project ownership in development

  Scenario: A development server hands the sample demo a working review token
    When I request the sample config
    Then the sample config carries a review token
    And the review token authenticates a review request

  Scenario: A signed-in admin cannot manage the sample project they do not own
    Given a signed-in admin who is not the sample owner
    When the admin lists projects
    Then the sample project is not listed
    When the admin tries to open and change the sample project
    Then the sample project refuses every request
    And the sample project is unchanged
