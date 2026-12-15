import { IsIn, IsOptional, IsString } from 'class-validator';

export class ExportReportDto {
  @IsIn([
    'DAILY_SUMMARY',
    'DAILY_SHIPMENTS',
    'DAILY_SHIPPING_FEES',
    'INBOUND_DETAILS',
    'SKU_TURNOVER',
  ])
  reportType!:
    | 'DAILY_SUMMARY'
    | 'DAILY_SHIPMENTS'
    | 'DAILY_SHIPPING_FEES'
    | 'INBOUND_DETAILS'
    | 'SKU_TURNOVER';

  @IsOptional() @IsString() startDate?: string;
  @IsOptional() @IsString() endDate?: string;
  @IsOptional() @IsString() customerId?: string;

  @IsOptional()
  @IsIn(['CSV', 'XLSX'])
  fileFormat?: 'CSV' | 'XLSX';
}
