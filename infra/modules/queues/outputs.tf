output "trades_queue_url" {
  value = aws_sqs_queue.trades.url
}

output "trades_queue_arn" {
  value = aws_sqs_queue.trades.arn
}

output "trades_dlq_arn" {
  value = aws_sqs_queue.dlq.arn
}
