import { pendingScoringOpening } from './scoring-opening';

describe('pendingScoringOpening', () => {
  const camporee = {
    start_date: new Date('2027-02-19T00:00:00.000Z'),
    timezone: 'America/Mexico_City',
  };
  const event = {
    day_number: 2,
    starts_at: '09:30',
    status: 'publicado',
    local_camporee: camporee,
  };

  it('opens on the day and time of the event, in the camporee time zone', () => {
    // Day 2 = 20 Feb, 09:30 in Mexico City (UTC-6).
    const opensAt = new Date('2027-02-20T15:30:00.000Z');
    const before = new Date(opensAt.getTime() - 1);

    expect(pendingScoringOpening(event, before)).toEqual(opensAt);
    expect(pendingScoringOpening(event, opensAt)).toBeNull();
  });

  it('opens with the day when the event has no time', () => {
    expect(
      pendingScoringOpening(
        { ...event, day_number: 1, starts_at: null },
        new Date('2027-02-18T12:00:00.000Z'),
      ),
    ).toEqual(new Date('2027-02-19T06:00:00.000Z'));
  });

  it('uses the union camporee and its zone across a daylight-saving change', () => {
    // Clocks move forward on 14 Mar 2027 in New York: UTC-4 from 03:00.
    expect(
      pendingScoringOpening(
        {
          day_number: 2,
          starts_at: '08:00',
          status: 'programado',
          union_camporee: {
            start_date: new Date('2027-03-13T00:00:00.000Z'),
            timezone: 'America/New_York',
          },
        },
        new Date('2027-03-01T00:00:00.000Z'),
      ),
    ).toEqual(new Date('2027-03-14T12:00:00.000Z'));
  });

  it.each(['en_curso', 'realizado'])(
    'is open when the organizer marked the event %s',
    (status) => {
      expect(
        pendingScoringOpening(
          { ...event, status },
          new Date('2027-01-01T00:00:00.000Z'),
        ),
      ).toBeNull();
    },
  );
});
