#!/bin/bash
# Kafka sağlıklı olduktan sonra bir kez çalışan kafka-init konteynerinin betiği.
# Otomatik konu oluşturma kapalıdır; konular burada açıkça tanımlanır (rapor 3.4).
set -euo pipefail

BOOTSTRAP="kafka:9092"
TOPICS_CMD="/opt/kafka/bin/kafka-topics.sh --bootstrap-server ${BOOTSTRAP}"
PARTITIONS=3

create_topic() {
  local name="$1"; shift
  ${TOPICS_CMD} --create --if-not-exists --topic "${name}" \
    --partitions "${PARTITIONS}" --replication-factor 1 "$@"
  echo "Konu hazır: ${name}"
}

# Alan olayları: her servis yalnızca kendi konusuna yazar
create_topic identity.events
create_topic shipment.events
create_topic billing.events
create_topic dispatch.events
create_topic location.events

# Kurye konumları yalnızca 1 saat saklanır
create_topic courier.locations --config retention.ms=3600000

# Tüketici servislerin hata kuyrukları (3 denemede işlenemeyen mesajlar)
for service in shipment billing dispatch tracking notification location; do
  create_topic "${service}.dlq"
done

${TOPICS_CMD} --list
