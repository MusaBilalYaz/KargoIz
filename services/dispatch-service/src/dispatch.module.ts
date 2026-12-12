import { Module } from '@nestjs/common';
import { DISPATCH_CONFIG, loadDispatchConfig } from './config';
import { DirectoryController } from './directory/directory.controller';
import { DirectoryService } from './directory/directory.service';
import { CourierController, DispatchController } from './operations/controllers';
import { OperationsService } from './operations/operations.service';

/** Servisin iş mantığı. Kafka tüketicisi ve zamanlayıcı AppModule'de bağlanır. */
@Module({
  controllers: [DirectoryController, DispatchController, CourierController],
  providers: [{ provide: DISPATCH_CONFIG, useFactory: loadDispatchConfig }, DirectoryService, OperationsService],
  exports: [OperationsService, DirectoryService, DISPATCH_CONFIG],
})
export class DispatchModule {}
