Feature: Admin page modules

  The admin page loads its entry and every relative admin module it imports at
  the same page version, so one cache bump reaches the whole admin UI.

  Scenario: The admin page loads every module at the page version
    Given the server runs with a local HTTP origin
    When a visitor opens the admin page
    Then the admin page script and every module it imports carry the same version
    And every admin module the page loads answers 200

  Scenario: The admin page loads the project form module at the page version
    Given the server runs with a local HTTP origin
    When a visitor opens the admin page
    Then the admin page script and every module it imports carry the same version
    And the admin page loads the module "project-form.js"

  Scenario: The admin page loads the project list module at the page version
    Given the server runs with a local HTTP origin
    When a visitor opens the admin page
    Then the admin page script and every module it imports carry the same version
    And the admin page loads the module "project-list.js"

  Scenario: The admin page loads the connections module at the page version
    Given the server runs with a local HTTP origin
    When a visitor opens the admin page
    Then the admin page script and every module it imports carry the same version
    And the admin page loads the module "connections.js"
