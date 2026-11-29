# Trade queue with a dead-letter queue. A message that fails 5 times moves to
# the DLQ instead of retrying forever, so a bad trade never blocks the rest.
# Encrypted with SQS-managed keys (free).

resource "aws_sqs_queue" "dlq" {
  name                      = "${var.name}-trades-dlq"
  message_retention_seconds = 1209600 # 14 days, the maximum, to investigate failures
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "trades" {
  name                       = "${var.name}-trades"
  visibility_timeout_seconds = 60
  message_retention_seconds  = 345600 # 4 days
  receive_wait_time_seconds  = 20     # long polling: fewer, cheaper requests
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = 5
  })
}

# Only the trades queue may send to this DLQ.
resource "aws_sqs_queue_redrive_allow_policy" "dlq" {
  queue_url = aws_sqs_queue.dlq.id

  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.trades.arn]
  })
}
