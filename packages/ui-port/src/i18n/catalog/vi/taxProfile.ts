import type { LocaleSection } from "../../types";
import type { taxProfile as en } from "../en/taxProfile";

export const taxProfile = {
  "settings.taxProfile.title": "Hồ sơ thuế",
  "settings.taxProfile.optional": "Không bắt buộc",
  "settings.taxProfile.intro":
    "Thông tin về bạn mà tờ khai thuế thu nhập cá nhân của Séc (DPFDP7) cần ngoài sổ sách: gia đình, khuyết tật, các khoản khấu trừ và tiền tạm nộp. Chỉ điền những gì áp dụng cho bạn; ô để trống sẽ không được gửi.",
  "settings.taxProfile.managersOnly":
    "Chỉ chủ sở hữu và quản trị viên mới xem và sửa được hồ sơ thuế.",
  "settings.taxProfile.saved": "Đã lưu hồ sơ thuế.",
  "settings.taxProfile.fixErrors": "Hãy sửa các ô được đánh dấu trước khi lưu.",
  "settings.taxProfile.notSet": "Chưa đặt",

  "settings.taxProfile.taxpayer.title": "Người nộp thuế và giá trị mặc định khi nộp",
  "settings.taxProfile.taxpayer.intro":
    "Nếu để trống họ tên, tên doanh nghiệp của bạn sẽ được dùng. Chi cục thuế khu vực và chế độ chi phí mặc định được điền sẵn vào tệp xuất; cơ quan thuế bạn chọn ngay trong tệp xuất.",
  "settings.taxProfile.field.firstName": "Tên",
  "settings.taxProfile.field.lastName": "Họ",
  "settings.taxProfile.field.title": "Học vị",
  "settings.taxProfile.field.birthDate": "Ngày sinh",
  "settings.taxProfile.field.birthNumber": "Mã số cá nhân (rodné číslo)",
  "settings.taxProfile.field.birthNumberHint": "9 hoặc 10 chữ số; dấu gạch chéo không bắt buộc.",
  "settings.taxProfile.field.birthDateHint": "Chỉ khi chưa được cấp mã số cá nhân.",
  "settings.taxProfile.field.office": "Cơ quan thuế",
  "settings.taxProfile.field.workplace": "Chi cục thuế khu vực mặc định",
  "settings.taxProfile.field.workplaceHint": "4 chữ số, ví dụ 2001.",
  "settings.taxProfile.field.expenseMode": "Cách tính chi phí mặc định",
  "settings.taxProfile.field.czNace": "Hoạt động chính (CZ-NACE)",
  "settings.taxProfile.field.czNaceHint": "Tối đa 6 chữ số, ví dụ 62010.",

  "settings.taxProfile.family.title": "Gia đình",
  "settings.taxProfile.spouse.toggle": "Áp dụng khoản giảm trừ cho vợ/chồng",
  "settings.taxProfile.spouse.hint":
    "Vợ hoặc chồng sống chung hộ, đã chăm sóc con dưới 3 tuổi và có thu nhập cả năm không quá 68.000 CZK.",
  "settings.taxProfile.spouse.legend": "Vợ/chồng",
  "settings.taxProfile.children.legend": "Con",
  "settings.taxProfile.children.hint":
    "Con phụ thuộc sống chung hộ. Thứ tự và số tháng được nhập riêng cho từng năm tính thuế bên dưới.",
  "settings.taxProfile.children.empty": "Chưa thêm con nào.",
  "settings.taxProfile.children.add": "Thêm con",
  "settings.taxProfile.children.remove": "Xóa con",
  "settings.taxProfile.children.heading": "Con {number}",
  "settings.taxProfile.children.order1": "Con thứ nhất",
  "settings.taxProfile.children.order2": "Con thứ hai",
  "settings.taxProfile.children.order3": "Con thứ ba trở đi",

  "settings.taxProfile.disability.title": "Khuyết tật và ZTP/P",
  "settings.taxProfile.disability.label": "Lương hưu do mất sức lao động",
  "settings.taxProfile.disability.none": "Không có",
  "settings.taxProfile.disability.degree_1_2": "Mức một hoặc mức hai",
  "settings.taxProfile.disability.degree_3": "Mức ba",
  "settings.taxProfile.disability.hint":
    "Nhập số tháng hưởng lương hưu và số tháng có thẻ ZTP/P cho từng năm tính thuế bên dưới.",

  "settings.taxProfile.year.title": "Thông tin theo năm",
  "settings.taxProfile.year.label": "Năm tính thuế",
  "settings.taxProfile.year.intro":
    "Thông tin cho một năm tính thuế. Số tháng là số tháng điều kiện được đáp ứng.",
  "settings.taxProfile.year.activityMonths": "Số tháng kinh doanh",
  "settings.taxProfile.year.spouseMonths": "Số tháng giảm trừ cho vợ/chồng",
  "settings.taxProfile.year.spouseZtppMonths": "Trong đó, số tháng vợ/chồng có thẻ ZTP/P",
  "settings.taxProfile.year.disabilityMonths": "Số tháng hưởng lương hưu do mất sức",
  "settings.taxProfile.year.ztppMonths": "Số tháng bạn có thẻ ZTP/P",
  "settings.taxProfile.year.childMonths": "{name}: số tháng sống chung hộ",
  "settings.taxProfile.year.childOrder": "{name}: thứ tự",
  "settings.taxProfile.year.childZtppMonths": "{name}: trong đó, số tháng có ZTP/P",
  "settings.taxProfile.year.unnamedChild": "Con {number}",

  "settings.taxProfile.deductions.legend": "Các khoản khấu trừ (§ 15)",
  "settings.taxProfile.deductions.giftsCzk": "Tiền quyên góp (CZK)",
  "settings.taxProfile.deductions.giftsHint":
    "Được khấu trừ khi tổng lớn hơn 2 % cơ sở tính thuế hoặc ít nhất 1.000 CZK; tối đa 30 % cơ sở tính thuế.",
  "settings.taxProfile.deductions.mortgageInterestCzk": "Lãi vay mua nhà ở (CZK)",
  "settings.taxProfile.deductions.mortgageMonths": "Số tháng đã trả lãi",
  "settings.taxProfile.deductions.mortgagePre2021": "Nhà ở mua trước năm 2021",
  "settings.taxProfile.deductions.mortgageHint":
    "Tối đa 150.000 CZK mỗi năm, hoặc 300.000 CZK với nhà ở mua trước năm 2021.",
  "settings.taxProfile.deductions.pensionCzk": "Tiết kiệm hưu trí (CZK)",
  "settings.taxProfile.deductions.lifeInsuranceCzk": "Bảo hiểm nhân thọ tư nhân (CZK)",
  "settings.taxProfile.deductions.dipCzk": "Sản phẩm đầu tư dài hạn, DIP (CZK)",
  "settings.taxProfile.deductions.longTermCareCzk": "Bảo hiểm chăm sóc dài hạn (CZK)",
  "settings.taxProfile.deductions.savingsHint":
    "Tiết kiệm hưu trí, bảo hiểm nhân thọ, DIP và bảo hiểm chăm sóc dài hạn cộng lại tối đa 48.000 CZK.",

  "settings.taxProfile.advances.legend": "Tiền thuế đã tạm nộp",
  "settings.taxProfile.advances.employerWithholdingCzk":
    "Tiền tạm nộp do người sử dụng lao động khấu trừ (CZK)",
  "settings.taxProfile.advances.taxAdvancesCzk": "Tiền thuế tạm nộp bạn đã trả (CZK)",
  "settings.taxProfile.advances.lumpSumAdvancesCzk": "Tiền tạm nộp theo chế độ khoán (CZK)",

  "settings.taxProfile.hint.invalid": "Hãy kiểm tra định dạng.",
  "settings.taxProfile.hint.required": "Bắt buộc.",
  "settings.taxProfile.hint.birthNeeded": "Nhập mã số cá nhân; nếu chưa được cấp, nhập ngày sinh.",
  "settings.taxProfile.hint.futureDate": "Ngày không được ở tương lai.",
  "settings.taxProfile.hint.months": "Nhập số tháng nguyên, tối đa 12.",
  "settings.taxProfile.hint.czk": "Nhập số koruna nguyên.",
  "settings.taxProfile.hint.ztppAboveMonths": "Không được vượt quá số tháng ở trên.",
  "settings.taxProfile.hint.orderMonthsAbove": "Các con cùng thứ tự có tổng hơn 12 tháng.",
} as const satisfies LocaleSection<"vi", typeof en>;
