#!/bin/bash
# PostgreSQL konteyneri ilk kez başlarken bir kez çalışır.
# Her servis için ayrı bir veritabanı ve yalnızca o veritabanına bağlanabilen bir kullanıcı açar
# (servis başına veritabanı deseni, rapor 4.5 ve 5.4).
set -euo pipefail

create_service_database() {
  local database="$1" user="$2" password="$3"
  echo "Veritabanı oluşturuluyor: ${database} (kullanıcı: ${user})"
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<-EOSQL
    CREATE USER ${user} WITH PASSWORD '${password}';
    CREATE DATABASE ${database} OWNER ${user};
    REVOKE ALL ON DATABASE ${database} FROM PUBLIC;
EOSQL
}

create_service_database identity_db identity_user "$IDENTITY_DB_PASSWORD"
create_service_database shipment_db shipment_user "$SHIPMENT_DB_PASSWORD"
create_service_database billing_db billing_user "$BILLING_DB_PASSWORD"
create_service_database dispatch_db dispatch_user "$DISPATCH_DB_PASSWORD"
create_service_database notification_db notification_user "$NOTIFICATION_DB_PASSWORD"
