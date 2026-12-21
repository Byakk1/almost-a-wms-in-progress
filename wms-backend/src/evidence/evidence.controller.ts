import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ok } from '../common/api-response';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { EvidenceService } from './evidence.service';
import {
  CommitEvidenceDto,
  ListEvidenceQueryDto,
  MAX_EVIDENCE_SIZE_BYTES,
  PresignEvidenceDto,
} from './evidence.dto';

interface ActorReq extends Request {
  user?: { sub?: string; email?: string; role?: string };
}

@Controller('evidence')
export class EvidenceController {
  constructor(private readonly svc: EvidenceService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('presign')
  async presign(@Body() body: PresignEvidenceDto) {
    return ok(await this.svc.presign(body));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('commit')
  async commit(@Body() body: CommitEvidenceDto, @Req() req: ActorReq) {
    return ok(await this.svc.commit(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get()
  async list(@Query() query: ListEvidenceQueryDto) {
    return ok(await this.svc.listByEntity(query));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get(':id/url')
  async signedUrl(@Param('id') id: string) {
    return ok(await this.svc.getSignedUrl(id));
  }

  /**
   * Local-disk presigned PUT target (HMAC-SHA256 + TTL verified inside EvidenceStorageService).
   * Accepts raw binary payload (`image/*`, `video/mp4`, `application/octet-stream`).
   */
  @Public()
  @Put('local-upload/:token')
  async localUpload(@Param('token') token: string, @Req() req: Request) {
    let buf: Buffer;
    if (Buffer.isBuffer(req.body)) {
      buf = req.body;
    } else {
      const chunks: Buffer[] = [];
      let received = 0;
      const hardCap = MAX_EVIDENCE_SIZE_BYTES + 1024;
      for await (const chunk of req) {
        const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        received += piece.length;
        if (received > hardCap) {
          throw new BadRequestException(
            `上传文件体积超过上限（最大 ${Math.round(MAX_EVIDENCE_SIZE_BYTES / (1024 * 1024))} MB）`,
          );
        }
        chunks.push(piece);
      }
      buf = Buffer.concat(chunks);
    }
    return ok(await this.svc.handleLocalUpload(token, buf));
  }

  /** Local-disk presigned GET target (HMAC-SHA256 + TTL verified inside EvidenceStorageService). */
  @Public()
  @Get('local-download/:token')
  async localDownload(@Param('token') token: string, @Res() res: Response) {
    const file = await this.svc.handleLocalDownload(token);
    res.setHeader('Content-Type', file.mediaType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Content-Disposition', `inline; filename="${file.fileName.replace(/"/g, '')}"`);
    res.send(file.buffer);
  }
}
