const {dateToZonedDateString,getSafeTimeZone}=require('./timeZone');
function validateBookingPolicy(barber,startAt,now=new Date()) {
 const start=new Date(startAt), days=Number(barber.bookingDaysAhead??5), notice=Number(barber.minimumBookingNoticeHours??0);
 if(!Number.isFinite(start.getTime())) return {ok:false,message:'Invalid appointment date'};
 if(start.getTime()<now.getTime()+notice*3600000) return {ok:false,message:'Appointments require at least '+notice+' hours notice'};
 const zone=getSafeTimeZone(barber.timezone), last=new Date(dateToZonedDateString(now,zone)+'T00:00:00Z');last.setUTCDate(last.getUTCDate()+days);
 if(dateToZonedDateString(start,zone)>last.toISOString().slice(0,10)) return {ok:false,message:'Appointments can be booked up to '+days+' days ahead'};
 return {ok:true};
}
module.exports={validateBookingPolicy};