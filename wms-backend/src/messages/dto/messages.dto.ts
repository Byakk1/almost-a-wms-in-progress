import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export const MESSAGE_THREAD_CATEGORIES = ['PERSONAL', 'TEAMS', 'DISPATCH'] as const;
export type MessageThreadCategory = (typeof MESSAGE_THREAD_CATEGORIES)[number];

export class CreateMessageThreadDto {
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsString()
  @IsNotEmpty({ message: '会话标题不能为空' })
  @MaxLength(120)
  title!: string;

  @IsOptional()
  @IsIn(MESSAGE_THREAD_CATEGORIES, {
    message: `会话分类必须是 ${MESSAGE_THREAD_CATEGORIES.join(' / ')}`,
  })
  category?: MessageThreadCategory;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  refType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  refNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  initialMessage?: string;
}

export class PostTeamMessageDto {
  @IsString()
  @IsNotEmpty({ message: '消息内容不能为空' })
  @MaxLength(2000)
  content!: string;
}
