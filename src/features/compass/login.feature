Feature: Compass Login
  As a Compass user
  I want to log into Compass
  So that I can access the Compass application

  Scenario: Login to Compass
    Given I navigate to the Compass login page
    When I log into Compass with username "vmazharau-vcc@vaticahealth-labs.com" and password "Swsdemotest@1"
    Then I should be logged into Compass
