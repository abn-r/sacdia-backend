import 'reflect-metadata';
import { AnnualReportsController } from '../annual-reports/annual-reports.controller';
import { QuarterlyReportsController } from '../quarterly-reports/quarterly-reports.controller';
import { ClubMonthlyReportsController } from '../monthly-reports/club-monthly-reports.controller';
import { ReportsDeliveryController } from './reports-delivery.controller';
import { AUTHORIZATION_RESOURCE_KEY } from '../common/decorators/authorization-resource.decorator';

/**
 * The pastor reads the quarterly and annual reports of the clubs in their
 * districts from the club detail (2026-12-04): the club routes opt in with
 * `pastorDistrict`, the admin routes do not.
 */
describe('periodic report routes for the district pastor', () => {
  const metadata = (handler: object) =>
    Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, handler);

  it.each([
    ['annual list', AnnualReportsController.prototype.listForClub],
    ['annual detail', AnnualReportsController.prototype.getForClub],
    ['annual pdf', AnnualReportsController.prototype.downloadPdfUser],
    ['quarterly list', QuarterlyReportsController.prototype.listForClub],
    ['quarterly detail', QuarterlyReportsController.prototype.getForClub],
    ['quarterly pdf', QuarterlyReportsController.prototype.downloadPdfUser],
    ['monthly club list', ClubMonthlyReportsController.prototype.listForClub],
    ['monthly club pdf', ClubMonthlyReportsController.prototype.downloadPdf],
    ['club delivery', ReportsDeliveryController.prototype.getClubDelivery],
  ])('%s admits the pastor of the club district', (_name, handler) => {
    expect(metadata(handler)).toEqual({
      type: 'club',
      clubIdParam: 'clubId',
      pastorDistrict: true,
    });
  });

  it('keeps the pastor off the admin report routes', () => {
    const adminHandlers = [
      ...Object.getOwnPropertyNames(AnnualReportsController.prototype).map(
        (name) => ({ controller: AnnualReportsController, name }),
      ),
      ...Object.getOwnPropertyNames(QuarterlyReportsController.prototype).map(
        (name) => ({ controller: QuarterlyReportsController, name }),
      ),
    ].filter(
      ({ name }) =>
        ![
          'constructor',
          'listForClub',
          'getForClub',
          'downloadPdfUser',
        ].includes(name),
    );

    expect(adminHandlers.length).toBeGreaterThan(0);
    for (const { controller, name } of adminHandlers) {
      const handler = (controller.prototype as Record<string, object>)[name];
      expect(metadata(handler)?.pastorDistrict).toBeUndefined();
    }
  });
});
