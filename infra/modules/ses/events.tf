locals {
  failures = ["BOUNCE", "COMPLAINT", "REJECT", "DELIVERY_DELAY", "RENDERING_FAILURE"]
}

# Publishing requires a separately reviewed, account-bound topic policy.
# No subscriptions or permissions are created here.
resource "aws_sns_topic" "events" {
  region = var.region
  name   = "${var.name_prefix}-ses-events"
}

resource "aws_sesv2_configuration_set_event_destination" "sns" {
  for_each               = aws_sesv2_configuration_set.tx
  region                 = var.region
  configuration_set_name = each.value.configuration_set_name
  event_destination_name = "sns"
  event_destination {
    enabled              = true
    matching_event_types = local.failures
    sns_destination {
      topic_arn = aws_sns_topic.events.arn
    }
  }
}

resource "aws_sesv2_configuration_set_event_destination" "cloudwatch" {
  for_each               = aws_sesv2_configuration_set.tx
  region                 = var.region
  configuration_set_name = each.value.configuration_set_name
  event_destination_name = "cloudwatch"
  event_destination {
    enabled              = true
    matching_event_types = concat(local.failures, ["SEND", "DELIVERY"])
    cloud_watch_destination {
      dimension_configuration {
        dimension_name          = "ses:configuration-set"
        dimension_value_source  = "MESSAGE_TAG"
        default_dimension_value = each.value.configuration_set_name
      }
    }
  }
}
