-- Independent check on corridors.geojson: buses per stop, counted straight from the raw GTFS tables (no shapes, no corridors.py).
-- Run from a directory holding the unzipped feed: `duckdb -csv < spot_check.sql`
-- 2027-01-13 is a Wednesday with no calendar_dates entries, so calendar.txt alone gives its service.
with service as (
    select service_id from read_csv('calendar.txt', all_varchar = true) calendar
    where wednesday = '1' and '20270113' between start_date and end_date
), day_trips as (
    select trip_id, route_id from read_csv('trips.txt', all_varchar = true) trips
    join read_csv('routes.txt', all_varchar = true) routes using (route_id)
    join service using (service_id)
    where route_type = '3'
), visits as (
    select stop_id, route_id, split_part(departure_time, ':', 1)::int as hour
    from read_csv('stop_times.txt', all_varchar = true) stop_times
    join day_trips using (trip_id)
), per_route as (
    select stop_id, route_id,
        count(*) filter (hour in (7, 8)) as am,
        count(*) filter (hour between 9 and 15) as md,
        count(*) filter (hour between 16 and 18) as pm,
        count(*) filter (hour between 19 and 21) as ev
    from visits group by all
)
select stop_id, trim(stop_name) as stop_name, stop_lat::double as lat, stop_lon::double as lon,
    sum(am) as am, sum(md) as md, sum(pm) as pm, sum(ev) as ev,
    string_agg(route_id || ':' || am, ' ' order by am desc, route_id) filter (am > 0) as am_routes
from per_route join read_csv('stops.txt', all_varchar = true) stops using (stop_id)
where stop_lat::double between 40.63 and 40.83 and stop_lon::double between -74.17 and -73.98
group by all order by am desc, stop_id;
