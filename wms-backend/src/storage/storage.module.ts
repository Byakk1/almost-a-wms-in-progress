import { Module } from '@nestjs/common';
import { StorageSnapshotController } from './storage-snapshot.controller';
import { StorageSnapshotService } from './storage-snapshot.service';

@Module({
  controllers: [StorageSnapshotController],
  providers: [StorageSnapshotService],
  exports: [StorageSnapshotService],
})
export class StorageModule {}
