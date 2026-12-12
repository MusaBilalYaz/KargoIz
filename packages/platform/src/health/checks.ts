import type { Admin, Kafka } from 'kafkajs';
import type { DataSource } from 'typeorm';
import type { HealthCheck } from './health';

export const postgresCheck = (dataSource: Pick<DataSource, 'query'>): HealthCheck => ({
  name: 'postgres',
  check: async () => {
    await dataSource.query('SELECT 1');
  },
});

export function kafkaCheck(kafka: Pick<Kafka, 'admin'>): HealthCheck {
  let admin: Admin | undefined;
  return {
    name: 'kafka',
    check: async () => {
      if (!admin) {
        const client = kafka.admin();
        await client.connect();
        admin = client;
      }
      await admin.describeCluster();
    },
  };
}
