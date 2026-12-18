import { Module } from '@nestjs/common';
import { StorageSnapshotController } from './storage-snapshot.controller';
import { StorageSnapshotService } from './storage-snapshot.service';
import { LpnContainersController } from './lpn-containers.controller';
import { LpnContainersService } from './lpn-containers.service';

@Module({
  controllers: [StorageSnapshotController, LpnContainersController],
  providers: [StorageSnapshotService, LpnContainersService],
  exports: [StorageSnapshotService, LpnContainersService],
})
export class StorageModule {}
