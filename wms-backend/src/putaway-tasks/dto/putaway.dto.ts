import { IsInt, IsNotEmpty, IsString, Min } from 'class-validator';
import { Type } from 'class-transformer';

/**
 * Body for PUT /putaway-tasks/:id/putaway — shelve a task's goods at one bin.
 *
 * `qty` is a confirmation, not an instruction: the service refuses anything other
 * than the task's own quantity (what was received). The checks here only reject
 * malformed input early; the service repeats them because scripts and jobs call it
 * without passing through the ValidationPipe.
 */
export class PutawayDto {
  @IsString()
  @IsNotEmpty({ message: '库位不能为空（locationId）' })
  locationId!: string; // a Location id or code

  @Type(() => Number)
  @IsInt({ message: '上架数量必须为整数' })
  @Min(1, { message: '上架数量必须 ≥ 1' })
  qty!: number;
}
