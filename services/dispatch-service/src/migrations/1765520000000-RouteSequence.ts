import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Kuryenin optimize edilmiş teslim sırası (1'den başlar); optimizasyon yapılmadıysa boştur. */
// Rota optimizasyonunun belirlediği teslim sırası görevin üzerinde saklanır (boşsa atama sırası geçerlidir).
export class RouteSequence1765520000000 implements MigrationInterface {
  name = 'RouteSequence1765520000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE delivery_tasks ADD COLUMN route_sequence int`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE delivery_tasks DROP COLUMN route_sequence`);
  }
}
