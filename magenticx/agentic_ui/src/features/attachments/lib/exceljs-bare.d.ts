/**
 * ExcelJS's prebuilt browser bundle has no typings of its own; it is the same
 * API as the package's main entry, whose declarations it borrows.
 */
declare module "exceljs/dist/exceljs.bare.min.js" {
  import ExcelJS from "exceljs";
  export default ExcelJS;
}
