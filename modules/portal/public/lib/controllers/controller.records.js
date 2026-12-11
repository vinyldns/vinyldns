/*
 * Copyright 2018 Comcast Cable Communications Management, LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

angular.module('controller.records', [])
    .controller('RecordsController', function ($scope, $timeout, $log, recordsService, zonesService, groupsService, pagingService, profileService, utilityService, $q) {

    /**
      * Scope data initial setup
      */

    $scope.query = "";
    $scope.nameSort = "asc";
    $scope.recordTypeSort = "none";
    $scope.nameSortSymbolUp = "toggle-on";
    $scope.nameSortSymbolDown = "toggle-off";
    $scope.recordTypeSortSymbolUp = "toggle-off";
    $scope.recordTypeSortSymbolDown = "toggle-off";
    $scope.alerts = [];

    $scope.recordTypes = ['A', 'AAAA', 'CNAME', 'DS', 'MX', 'NS', 'PTR', 'SRV', 'NAPTR', 'SSHFP', 'TXT'];
    $scope.ownershipTransferStatus = ['AutoApproved', 'Cancelled', 'ManuallyApproved', 'ManuallyRejected', 'Requested', 'PendingReview'];
    $scope.readRecordTypes = ['A', 'AAAA', 'CNAME', 'DS', 'MX', 'NS', 'PTR', "SOA", 'SRV', 'NAPTR', 'SSHFP', 'TXT'];
    $scope.selectedRecordTypes = [];
    $scope.naptrFlags = ["U", "S", "A", "P"];
    $scope.sshfpAlgorithms = [{name: '(1) RSA', number: 1}, {name: '(2) DSA', number: 2}, {name: '(3) ECDSA', number: 3},
        {name: '(4) Ed25519', number: 4}];
    $scope.sshfpTypes = [{name: '(1) SHA-1', number: 1}, {name: '(2) SHA-256', number: 2}];
    $scope.dsAlgorithms = [{name: '(3) DSA', number: 3}, {name: '(5) RSASHA1', number: 5},
        {name: '(6) DSA_NSEC3_SHA1', number: 6}, {name: '(7) RSASHA1_NSEC3_SHA1' , number: 7},
        {name: '(8) RSASHA256', number: 8}, {name: '(10) RSASHA512' , number: 10},
        {name: '(12) ECC_GOST', number: 12}, {name: '(13) ECDSAP256SHA256' , number: 13},
        {name: '(14) ECDSAP384SHA384', number: 14}, {name: '(15) ED25519', number: 15},
        {name: '(16) ED448', number: 16},{name: '(253) PRIVATEDNS', number: 253},
        {name: '(254) PRIVATEOID', number: 254}]
    $scope.dsDigestTypes = [{name: '(1) SHA1', number: 1}, {name: '(2) SHA256', number: 2}, {name: '(3) GOSTR341194', number: 3}, {name: '(4) SHA384', number: 4}]
    $scope.records = {};
    $scope.isOwnershipRequest = true;
    $scope.recordsetChangesPreview = {};
    $scope.recordsetChanges = {};
    $scope.currentRecord = {};
    $scope.zoneInfo = {};
    $scope.profile = {};
    $scope.recordSetCount = 0;
    $scope.canViewZone = false;
    var loadZonesPromise;
    var loadRecordsPromise;
    $scope.isNotRequestedGroupMember = false;

	$scope.ownershipTransferApproverStatus = [{value: 'ManuallyApproved' , label: 'Approve'},
                                            {value: 'ManuallyRejected',  label: 'Reject'}];

	$scope.adminOwnershipTransferApproverStatus = [{value: 'ManuallyApproved' , label: 'Approve'},
                                                 {value: 'ManuallyRejected',  label: 'Reject'},
                                                 {value: 'Cancelled',  label: 'Cancel'}];

	$scope.ownershipTransferRequestorStatus = [{value: 'Requested',  label: 'Request'},
	                                        {value: 'Cancelled',  label: 'Cancel'}];

    $scope.recordModalState = {
        CREATE: 0,
        UPDATE: 1,
        DELETE: 2,
        CONFIRM_UPDATE: 3,
        CONFIRM_DELETE: 4,
        VIEW_DETAILS: 5
    };

    $scope.disabledStates = [$scope.recordModalState.CONFIRM_UPDATE, $scope.recordModalState.CONFIRM_DELETE, $scope.recordModalState.VIEW_DETAILS];

    // read-only data for setting various classes/attributes in record modal
    $scope.recordModalParams = {
        readOnly: {
            class: "",
            readOnly: true
        },
        editable: {
            class: "record-edit",
            readOnly: false
        }
    };

    $scope.isZoneAdmin = false;
    $scope.canReadZone = false;
    $scope.canCreateRecords = false;
    $scope.isCurrentRecordSetOwner = false;

    // paging status for recordsets
    var recordsPaging = pagingService.getNewPagingParams(100);

    // paging status for record changes
    var changePaging = pagingService.getNewPagingParams(100);

    // Initialize Bootstrap tooltips
    $(document).ready(function() {
        $('[data-toggle="tooltip"]').tooltip();
    });

    // Function to copy the ID to clipboard
    $scope.copyToClipboard = function() {
        utilityService.copyToClipboard($scope.zoneInfo.id);
        // Trigger success alert using utilityService
        var alert = utilityService.success('Successfully copied Zone ID to clipboard');
        $scope.alerts.push(alert);
    };

    /**
      * Modal control functions
      */

    function isNotRequestedGroupMemberResponse(record, profileId) {
        if (record.recordSetGroupChange && isValidGroupId(record.recordSetGroupChange.requestedOwnerGroupId)) {
            return groupsService
                .getGroupMemberList(record.recordSetGroupChange.requestedOwnerGroupId)
                .then(response => {
                    if (response && response.data && Array.isArray(response.data.members)) {
                        $scope.isNotRequestedGroupMember = response.data.members.some(x => x.id !== profileId);
                    } else {
                        $log.debug("Group data or members list is missing:", response);
                    }
                    return $scope.isNotRequestedGroupMember;
                })
                .catch(error => {
                    handleError(error, 'groupsService::getIsNotRequestedGroupMember-failure');
                    return false;
                });
        } else {
            return Promise.resolve(false);
        }
    }

    $scope.recordSetGroupOwnershipStatus = function recordSetGroupOwnershipStatus(groupId, profileId, record) {
        if (!isValidGroupId(groupId)) {
            return Promise.resolve();
        }
        function success(response) {
           var ownershipTransferStatus;
           const status = record.recordSetGroupChange && record.recordSetGroupChange.ownershipTransferStatus
                          ? record.recordSetGroupChange.ownershipTransferStatus : "None";
           isNotRequestedGroupMemberResponse(record, profileId).then(result => {
            if($scope.profile.isSuper || $scope.profile.isSupport || $scope.profile.isZoneAdmin){
                if (status === "AutoApproved" ||
                     status === "ManuallyRejected" ||
                     status === "ManuallyApproved" ||
                     status === "None" ||
                     status === "Cancelled") {
                    record.isCurrentRecordSetOwner = false;
                    $scope.currentOwnershipTransferApprover = false;
                    ownershipTransferStatus = $scope.ownershipTransferRequestorStatus;
                 }else if (status === "PendingReview") {
                    record.isCurrentRecordSetOwner = true;
                    $scope.currentOwnershipTransferApprover = true;
                    ownershipTransferStatus = $scope.adminOwnershipTransferApproverStatus;
                 }
               }else if(response.data.members.some(x => x.id === profileId)){
                   ownershipTransferStatus = $scope.ownershipTransferApproverStatus;
                   $scope.currentOwnershipTransferApprover= true;
                   record.isCurrentRecordSetOwner = true;
               }else if ($scope.isNotRequestedGroupMember && status === "PendingReview"){return;}
               else{
                   ownershipTransferStatus = $scope.ownershipTransferRequestorStatus;
                   $scope.currentOwnershipTransferApprover= false;
                   record.isCurrentRecordSetOwner= false;
               }
               $scope.ownershipTransferStatus = ownershipTransferStatus
           })
        };
        return groupsService
            .getGroupMemberList(groupId)
            .then(success)
            .catch(function (error) {
                handleError(error, 'groupsService::getGroupMemberList-failure');
            });
    };

    function isValidGroupId(groupId) {
        return groupId != undefined && groupId != null && groupId != "null";
    }

    function getGroup(groupId) {
        if (isValidGroupId(groupId)){
            $log.debug('groupsService::getGroup-success');
            function success(response) {
                 $scope.recordSetRequestedOwnershipName = response.data.name;
            }
            return groupsService
                .getGroup(groupId)
                .then(success)
                .catch(function (error) {
                    handleError(error, 'groupsService::getGroup-failure');
                });
         }
        else {$scope.recordSetRequestedOwnershipName = "None";}
    };

    $scope.deleteRecord = function(record) {
        $scope.currentRecord = angular.copy(record);
        $scope.recordModal = {
            action: $scope.recordModalState.CONFIRM_DELETE,
            title: "Delete record",
            basics: $scope.recordModalParams.readOnly,
            details: $scope.recordModalParams.readOnly,
            sharedZone: $scope.zoneInfo.shared,
            sharedDisplayEnabled: $scope.sharedDisplayEnabled
        };
        $("#record_modal").modal("show");
    };

    $scope.createRecord = function(defaultTtl) {
        record = {
            type: "A",
            ttl: defaultTtl,
            dsItems: [{keytag:'', algorithm: '', digesttype: '', digest: ''}],
            mxItems: [{preference:'', exchange:''}],
            srvItems: [{priority:'', weight:'', port:'', target:''}],
            naptrItems: [{order:'', preference:'', flags:'', service:'', regexp:'', replacement:''}],
            sshfpItems: [{algorithm:'', type:'', fingerprint:''}]
        };
        $scope.currentRecord = angular.copy(record);
        $scope.recordModal = {
            action: $scope.recordModalState.CREATE,
            title: "Create record",
            basics: $scope.recordModalParams.editable,
            details: $scope.recordModalParams.editable,
            sharedZone: $scope.zoneInfo.shared,
            sharedDisplayEnabled: $scope.sharedDisplayEnabled
        };
        $scope.addRecordForm.$setPristine();
        $("#record_modal").modal("show");
    };

    $scope.editRecord = function(record) {
        $scope.currentRecord = angular.copy(record);
        if ($scope.currentRecord.recordSetGroupChange == undefined){
            $scope.currentRecord.recordSetGroupChange = {}
            $scope.currentRecord.recordSetGroupChange.requestedOwnerGroupId = angular.copy(record.ownerGroupId);
            $scope.currentRecord.recordSetGroupChange.ownershipTransferStatus = angular.copy("AutoApproved");
        }
        getGroup($scope.currentRecord.recordSetGroupChange.requestedOwnerGroupId);
        $scope.recordModal = {
            previous: angular.copy(record),
            action: $scope.recordModalState.UPDATE,
            title: "Update record",
            basics: $scope.recordModalParams.readOnly,
            details: $scope.recordModalParams.editable,
            sharedZone: $scope.zoneInfo.shared,
            sharedDisplayEnabled: $scope.sharedDisplayEnabled
        };
        $scope.addRecordForm.$setPristine();
        $("#record_modal").modal("show");
    };

    $scope.requestOwnership = function(record) {
            $scope.currentRecord = angular.copy(record);
            if ($scope.currentRecord.recordSetGroupChange == undefined){
                $scope.currentRecord.recordSetGroupChange = {}
                $scope.currentRecord.recordSetGroupChange.requestedOwnerGroupId = angular.copy(record.ownerGroupId);
                $scope.currentRecord.recordSetGroupChange.ownershipTransferStatus = angular.copy("Requested");
            }
            $scope.currentRecord.recordSetGroupChange.ownershipTransferStatus = angular.copy("Requested");
            $scope.recordModal = {
                action: $scope.recordModalState.UPDATE,
                title: "Request Ownership transfer",
                basics: $scope.recordModalParams.readOnly,
                details: $scope.recordModalParams.editable,
                sharedZone: $scope.zoneInfo.shared,
                sharedDisplayEnabled: $scope.sharedDisplayEnabled,
                isCurrentRecordOwnerGroup : false
            };
        $scope.recordOwnershipForm.$setPristine();
            $("#record_modal_ownership").modal("show");
        };

    $scope.requestOwnershipTransfer = function(record, isOwnershipRequest) {
            $scope.currentRecord = angular.copy(record);
            if (record.recordSetGroupChange == undefined){
                record.recordSetGroupChange = {}
            }
            $scope.currentRecord.recordSetGroupChange = angular.copy(record.recordSetGroupChange);
            $scope.recordModal = {
                previous: angular.copy(record),
                action: $scope.recordModalState.UPDATE,
                title: "Request Ownership transfer",
                basics: $scope.recordModalParams.readOnly,
                details: $scope.recordModalParams.editable,
                sharedZone: $scope.zoneInfo.shared,
                sharedDisplayEnabled: $scope.sharedDisplayEnabled,
                isCurrentRecordOwnerGroup : false
            };

        var currentRecordOwnerGroupId = $scope.currentRecord.ownerGroupId;
        if (isOwnershipRequest && $scope.currentRecord.recordSetGroupChange.ownershipTransferStatus != "PendingReview") {
        $scope.currentRecord.recordSetGroupChange.requestedOwnerGroupId = angular.copy(null);
        $scope.currentRecord.recordSetGroupChange.ownershipTransferStatus = angular.copy(null);
        }else ($scope.currentRecord.recordSetGroupChange.ownershipTransferStatus = angular.copy(null))
        getGroup($scope.currentRecord.recordSetGroupChange.requestedOwnerGroupId);
        $scope.ownershipTransferApprover = false;
        $scope.ownershipTransferRequestor = false;

        if (currentRecordOwnerGroupId != undefined){$scope.recordModal.isCurrentRecordOwnerGroup = true
        }else{ $scope.recordModal.isCurrentRecordOwnerGroup = false }

        if ($scope.zoneInfo.shared == true && $scope.recordModal.isCurrentRecordOwnerGroup){
            $scope.recordSetGroupOwnershipStatus(currentRecordOwnerGroupId, $scope.profile.id, record);
            $scope.ownershipTransferApproverStatus.forEach(function(ownershipTransferApproverStatus, index) {
                if (ownershipTransferApproverStatus.value.indexOf($scope.currentRecord.recordSetGroupChange.ownershipTransferStatus) > -1)
                    {$scope.ownershipTransferApprover = true}else{$scope.ownershipTransferRequestor = true}})
        }
        $scope.recordOwnershipForm.$setPristine();
            $("#record_modal_ownership_transfer").modal("show");
        };

    $scope.requestedOwnership = function() {

        var record = angular.copy($scope.currentRecord);
        record['onlyFour'] = true;
        if ($scope.recordOwnershipForm.$valid) {
            updateRecordSet(record);
            $scope.recordOwnershipForm.$setPristine();
            $("#record_modal_ownership").modal('hide');
        }
    };

    $scope.submitRequestedOwnershipTransfer = function () {
        var record = angular.copy($scope.currentRecord);
        record['onlyFour'] = true;
        var invalidRecordOwnershipForm = $scope.recordOwnershipForm.ownerGroupStatus.$viewValue != null &&
                                         $scope.recordOwnershipForm.ownerGroupStatus.$viewValue
        if ($scope.recordOwnershipForm.$valid && invalidRecordOwnershipForm) {
            updateRecordSet(record);
            $scope.recordOwnershipForm.$setPristine();
            $("#record_modal_ownership_transfer").modal('hide');
        }
    };

    $scope.confirmUpdate = function() {
        $scope.recordModal.action = $scope.recordModalState.CONFIRM_UPDATE;
        $scope.recordModal.details = $scope.recordModalParams.readOnly;
    };

    $scope.closeRecordModal = function() {
        $scope.addRecordForm.$setPristine();
    };

    $scope.viewRecordInfo = function(record) {
        $scope.currentRecord = recordsService.toDisplayRecord(record);
        $scope.recordModal = {
            action: $scope.recordModalState.VIEW_DETAILS,
            title: "Record Info",
            basics: $scope.recordModalParams.readOnly,
            details: $scope.recordModalParams.readOnly,
            sharedZone: $scope.zoneInfo.shared,
            sharedDisplayEnabled: $scope.sharedDisplayEnabled
        };
        getGroup($scope.currentRecord.recordSetGroupChange.requestedOwnerGroupId)
        $log.debug('RecordsController::viewRecordInfo', record);
        $("#record_modal").modal("show");
    };

    /**
      * Form submission functions
      */

    $scope.submitDeleteRecord = function(record) {
        deleteRecordSet(record);
        $("#record_modal").modal("hide");
    };

    $scope.submitCreateRecord = function() {
        var record = angular.copy($scope.currentRecord);
        record['onlyFour'] = true;
        if (!record.recordSetGroupChange) {
            record.recordSetGroupChange = {
                ownershipTransferStatus: "AutoApproved"
        };
        } else {
            record.recordSetGroupChange = angular.copy(record.recordSetGroupChange);
        }

        if ($scope.addRecordForm.$valid) {
            createRecordSet(record);

            $scope.addRecordForm.$setPristine();
            $("#record_modal").modal('hide');
        }
    };

    $scope.submitUpdateRecord = function () {
        var record = angular.copy($scope.currentRecord);
        record['onlyFour'] = true;
        if ($scope.addRecordForm.$valid) {
            updateRecordSet(record);
            $scope.addRecordForm.$setPristine();
            $("#record_modal").modal('hide');
        }
    };

    /**
      * Form helpers
      */

    $scope.recordsDiffer = function(left, right) {
        return !angular.equals(left, right);
    };

    $scope.clearRecord = function(record) {
        record.ttl = undefined;
        record.data = undefined;
        if ($scope.sharedDisplayEnabled && $scope.zoneInfo.shared) {
            record.ownerGroupId = undefined;
        }
    };

    $scope.getZoneStatusLabel = function() {
        switch($scope.zoneInfo["status"]) {
            case 'Active':
                return 'success';
            case 'Deleted':
                return 'danger';
            default:
                return 'info';
        }
    };

    $scope.getRecordChangeStatusLabel = function(status) {
        switch(status) {
            case 'Complete':
                return 'success';
            case 'Failed':
                return 'danger';
            default:
                return 'info';
        }
    };

    $scope.addNewDs = function() {
        var dataObj = {preference:'', exchange:''};
        $scope.currentRecord.dsItems.push(dataObj);
    };

    $scope.deleteDs = function(index) {
        $scope.currentRecord.dsItems.splice(index, 1);
        if($scope.currentRecord.dsItems.length == 0) {
            $scope.addNewDs();
        }
    };

    $scope.addNewMx = function() {
        var dataObj = {preference:'', exchange:''};
        $scope.currentRecord.mxItems.push(dataObj);
    };

    $scope.deleteMx = function(index) {
        $scope.currentRecord.mxItems.splice(index, 1);
        if($scope.currentRecord.mxItems.length == 0) {
            $scope.addNewMx();
        }
    };

    $scope.addNewSrv = function() {
        var dataObj = {priority:'', weight:'', port:'', target:''};
        $scope.currentRecord.srvItems.push(dataObj);
    };

    $scope.deleteSrv = function(index) {
        $scope.currentRecord.srvItems.splice(index, 1);
        if($scope.currentRecord.srvItems.length == 0) {
            $scope.addNewSrv();
        }
    };

    $scope.addNewNaptr = function() {
        var dataObj = {order:'', preference:'', flags:'', service:'', regexp:'', replacement:''};
        $scope.currentRecord.naptrItems.push(dataObj);
    };

    $scope.deleteNaptr = function(index) {
        $scope.currentRecord.naptrItems.splice(index, 1);
        if($scope.currentRecord.naptrItems.length == 0) {
            $scope.addNewNaptr();
        }
    };

    $scope.addNewSshfp = function() {
        var dataObj = {algorithm:'', type:'', fingerprint: ''};
        $scope.currentRecord.sshfpItems.push(dataObj);
    };

    $scope.deleteSshfp = function(index) {
        $scope.currentRecord.sshfpItems.splice(index, 1);
        if($scope.currentRecord.sshfpItems.length == 0) {
            $scope.addNewSshfp();
        }
    };

    /**
      * Service interaction functions
      */

    function deleteRecordSet(record) {
        return recordsService
            .delRecordSet($scope.zoneId, record.id)
            .then(recordSetSuccess("Delete Record"))
            .catch(function (error){
                handleError(error, 'recordsService::delRecordSet-failure');
            });
    }

    function createRecordSet(record) {
        var payload = recordsService.toVinylRecord(record);
        payload.zoneId = $scope.zoneId;
        return recordsService
            .createRecordSet($scope.zoneId, payload)
            .then(recordSetSuccess("Create Record"))
            .catch(function (error){
                handleError(error, 'recordsService::createRecordSet-failure');
            });
    }

    function updateRecordSet(record) {
        var payload = recordsService.toVinylRecord(record);
        payload.zoneId = $scope.zoneId;
        if (record.ownerGroupId) {
            payload.ownerGroupId = record.ownerGroupId;
        }
        return recordsService
            .updateRecordSet($scope.zoneId, record.id, payload)
            .then(recordSetSuccess("Update Record"))
            .catch(function (error){
                handleError(error, 'recordsService::updateRecordSet-failure');
            });
    }

    function recordSetSuccess(action) {
        return function(response) {
            showSuccess(action, response);
            $scope.refreshRecords();
            $scope.refreshRecordChangesPreview();
            $scope.refreshRecordChanges();
        }
    }

    function handleError(error, type) {
        var alert = utilityService.failure(error, type);
        $scope.alerts.push(alert);
        $scope.processing = false;
    }

    function showSuccess(requestType, response) {
        var msg = requestType + " " + response.statusText + " (HTTP "+response.status+"): ";
        var recordSet = response.data.recordSet;
        msg += recordSet.name+"/"+recordSet.type+" updated, status: '"+recordSet.status+"'";
        $scope.alerts.push({type: "success", content: msg});
        return response;
    }

    function getMembership(){
        groupsService
        .getGroupsStored()
        .then(
            function (results) {
                $scope.myGroups = results.groups;
                $scope.myGroupIds = results.groups.map(function(grp) {return grp['id']});
                determineAdmin()
            })
        .catch(function (error){
            handleError(error, 'groupsService::getGroupsStored-failure');
        });
    }

    function determineAdmin(){
        $scope.isZoneAdmin = $scope.profile.isSuper || isInAdminGroup();
        $scope.canReadZone = canReadZone();
        $scope.canViewZone = $scope.canReadZone || $scope.isZoneAdmin || $scope.zoneInfo.shared;
        $scope.canCreateRecords = $scope.zoneInfo.accessLevel == 'Delete' || canCreateRecordsViaAcl() || $scope.zoneInfo.shared;

        function canCreateRecordsViaAcl() {
            return $scope.zoneInfo.acl.rules.some(b => b.accessLevel == "Write" || b.accessLevel == "Delete")
        };
    }

    function isInAdminGroup() {
        var groupMember = false;
        var theGroupIndex = $scope.myGroupIds.indexOf($scope.zoneInfo.adminGroupId);
        if (theGroupIndex > -1) {
            var groupMemberIds = $scope.myGroups[theGroupIndex].members.map(function(member) {return member['id']});
            groupMember = groupMemberIds.indexOf($scope.profile.id) > -1;
        }
        return groupMember;
    }

    function canReadZone() {
        return $scope.myGroupIds.indexOf($scope.zoneInfo.adminGroupId) > -1;
    }

    function canAccessGroup(groupId) {
        return $scope.myGroupIds.indexOf(groupId) > -1;
    };

    /**
      * Global data-updating functions
      */

    $scope.refreshZone = function() {
        function success(response) {
            $log.debug('recordsService::getZone-success');
            $scope.zoneInfo = response.data.zone;
            // Get current user's groups and determine if they're an admin of this zone
            getMembership()
        }
        return recordsService
            .getZone($scope.zoneId)
            .then(success)
            .catch(function (error){
                handleError(error, 'recordsService::getZone-catch');
            });
    };

    var ZONE_SYNC = {
        pollIntervalMs: 3000,
        timeoutMs: 5 * 60 * 1000
    };
    $scope.zoneSync = ZONE_SYNC;
    var syncWatchTimer;

    function watchZoneSync(syncChange) {
        var startedAt = Date.now();
        function finish(change) {
            syncWatchTimer = undefined;
            var zoneName = $scope.zoneInfo.name;
            if (change.systemMessage) {
                $scope.alerts.push({type: 'danger',
                    content: 'Zone "' + zoneName + '" could not be synced: ' + change.systemMessage});
            } else {
                $scope.alerts.push(utilityService.success('Zone "' + zoneName + '" was synced successfully.'));
            }
            $scope.refreshZone();
            $scope.refreshRecords();
            $scope.refreshRecordChangesPreview();
            $scope.refreshRecordChanges();
        }

        function check(response) {
            var change = (response.data.zoneChanges || []).find(function(c) {
                return c.id === syncChange.id;
            });
            if (change && change.status !== syncChange.status) {
                finish(change);
            } else if (Date.now() - startedAt > ZONE_SYNC.timeoutMs) {
                syncWatchTimer = undefined;
            } else {
                schedule();
            }
        }

        function schedule() {
            syncWatchTimer = $timeout(poll, ZONE_SYNC.pollIntervalMs);
        }

        function poll() {
            return zonesService
                .getZoneChanges(undefined, undefined, $scope.zoneId)
                .then(check)
                .catch(function(error) {
                    syncWatchTimer = undefined;
                    handleError(error, 'zonesService::getZoneChanges-failure');
                });
        }

        schedule();
    }

    $scope.$on('$destroy', function() {
        if (syncWatchTimer) {
            $timeout.cancel(syncWatchTimer);
        }
    });

    $scope.syncZone = function() {
        function success(response) {
            $log.debug('recordsService::syncZone-success');
            // The API returns the queued sync zone change; its zone carries the in-progress status
            var syncChange = response.data;
            $scope.zoneInfo.status = syncChange.zone.status;
            $scope.alerts.push(utilityService.success('Zone sync started for "' + $scope.zoneInfo.name + '".'));
            if (syncWatchTimer) {
                $timeout.cancel(syncWatchTimer);
            }
            watchZoneSync(syncChange);
        }
        return recordsService
            .syncZone($scope.zoneId)
            .then(success)
            .catch(function (error){
                handleError(error, 'recordsService::syncZone-failure');
            });
    };

    $scope.refreshRecordChangesPreview = function() {
        function success(response) {
            $log.debug('recordsService::getRecordSetChanges-success');
            var newChanges = [];
            angular.forEach(response.data.recordSetChanges, function(change) {
                newChanges.push(change);
            });
            $scope.recordsetChangesPreview = newChanges;
        }
        return recordsService
            .listRecordSetChanges($scope.zoneId, 5)
            .then(success)
            .catch(function (error){
                handleError(error, 'recordsService::getRecordSetChanges-failure');
            });
    };

    $scope.refreshRecordChanges = function() {
        changePaging = pagingService.resetPaging(changePaging);
        function success(response) {
            $log.debug('recordsService::getRecordSetChanges-success');
            changePaging.next = response.data.nextId;
            updateChangeDisplay(response.data.recordSetChanges)
        }
        return recordsService
            .listRecordSetChanges($scope.zoneId, changePaging.maxItems, undefined)
            .then(success)
            .catch(function (error){
                handleError(error, 'recordsService::getRecordSetChanges-failure');
            });
    };

    function updateChangeDisplay(changes) {
        var newChanges = [];
        angular.forEach(changes, function(change) {
            newChanges.push(change);
        });
        $scope.recordsetChanges = newChanges;
    }

    $scope.refreshRecords = function() {
        recordsPaging = pagingService.resetPaging(recordsPaging);
        function success(response) {
            $log.debug('recordsService::listRecordSetsByZone-success ('+ response.data.recordSets.length +' records)');
            recordsPaging.next = response.data.nextId;
            updateRecordDisplay(response.data.recordSets);
        }
        return recordsService
            .listRecordSetsByZone($scope.zoneId, recordsPaging.maxItems, undefined, $scope.query, $scope.selectedRecordTypes.toString(), $scope.nameSort, $scope.recordTypeSort)
            .then(success)
            .catch(function (error){
                handleError(error, 'recordsService::listRecordSetsByZone-failure');
            });
    };

    function appendRecordsToCSV(csvRows, records) {
        records.forEach(function(recordset) {
            (recordset.records || []).forEach(function(record) {
                const recordData = Object.entries(record).map(function(entry) { return entry[0] + "=" + entry[1]; }).join("; ");
                const row = [
                    recordset.id,
                    recordset.fqdn || recordset.name,
                    recordset.type,
                    recordset.ttl,
                    '"' + recordData.replace(/"/g, '""') + '"'
                ];
                csvRows.push(row.join(","));
            });
        });
    }

    // Page through the zone, converting each page to CSV rows as it arrives so we
    // never hold the full recordset list and the assembled CSV in memory at once.
    function fetchAllRecordsAsCSV(filters) {
        const header = ["recordset_id", "fqdn", "record_type", "ttl", "record_data"];
        const csvRows = [header.join(",")];
        let nextId = undefined;
        function fetchPage() {
            return recordsService
                .listRecordSetsByZone($scope.zoneId, recordsPaging.maxItems, nextId, filters.query, filters.recordTypes, filters.nameSort, filters.recordTypeSort, false)
                .then(function(response) {
                    $log.info('recordsService::listRecordSetsByZone-success ('+ response.data.recordSets.length +' records)');
                    appendRecordsToCSV(csvRows, response.data.recordSets);
                    nextId = response.data.nextId;
                    if (nextId) {
                        return fetchPage();
                    } else {
                        return csvRows.join("\n");
                    }
                });
        }

        return fetchPage();
    }

    function sanitizeForFilename(value) {
        return String(value || "").replace(/\.+$/, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
    }

    function pad2(n) { return n < 10 ? '0' + n : '' + n; }

    // <zone>_recordsets[_<types>][_<name filter>]_<YYYY-MM-DD_HH-mm-ss>.csv
    function buildExportFilename(filters) {
        const now = new Date();
        const timestamp = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate()) + '_' +
            pad2(now.getHours()) + '-' + pad2(now.getMinutes()) + '-' + pad2(now.getSeconds());
        const parts = [sanitizeForFilename($scope.zoneInfo.name) || 'zone', 'recordsets'];
        if (filters.recordTypes) { parts.push(sanitizeForFilename(filters.recordTypes.replace(/,/g, '-'))); }
        if (filters.query) { parts.push(sanitizeForFilename(filters.query)); }
        parts.push(timestamp);
        return parts.filter(Boolean).join('_') + '.csv';
    }

    $scope.exportRecordsAsCSV = function() {
        if ($scope.exportingCSV) { return; }
        $scope.exportingCSV = true;
        // Snapshot filters so changing them mid-export doesn't mix results
        const filters = {
            query: $scope.query || null,
            recordTypes: ($scope.selectedRecordTypes || []).toString() || null,
            nameSort: $scope.nameSort,
            recordTypeSort: $scope.recordTypeSort
        };
        fetchAllRecordsAsCSV(filters).then(function(csvData) {
            const blob = new Blob([csvData], { type: 'text/csv' });
            const url = window.URL.createObjectURL(blob);
            const downloadLink = document.createElement('a');
            downloadLink.href = url;
            downloadLink.download = buildExportFilename(filters);
            document.body.appendChild(downloadLink);
            downloadLink.click();
            document.body.removeChild(downloadLink);
            setTimeout(function() { window.URL.revokeObjectURL(url); }, 0);
            $log.info('CSV file generated and download triggered');
        }).catch(function(error) {
            handleError(error, 'exportRecordsAsCSV-failure');
        }).finally(function() {
            $scope.exportingCSV = false;
        });
    };

    function updateRecordDisplay(records) {
        $q.all([loadZonesPromise, loadRecordsPromise])
            .then(function(){
                var newRecords = [];
                angular.forEach(records, function(record) {
                    newRecords.push(recordsService.toDisplayRecord(record, $scope.zoneInfo.name));
                });
                angular.forEach(newRecords, function(record) {
                    if(isValidGroupId(record.ownerGroupId)) {
                        $scope.recordSetGroupOwnershipStatus(record.ownerGroupId, $scope.profile.id, record);
                    }else {record.isCurrentRecordSetOwner= null;}
                });
                $scope.records = newRecords;
                $scope.getRecordSetCount();
                if($scope.records.length > 0) {
                  $("td.dataTables_empty").hide();
                } else {
                  $("td.dataTables_empty").show();
                }
            });
    };

    $scope.getRecordSetCount = function getRecordSetsCount() {
        function success(response) {
                 $log.debug('RecordService::getRecordSetsCount-success',  response.data);
                 return $scope.recordSetCount = response.data.count
             }
             return recordsService
                 .getRecordSetCount($scope.zoneId)
                 .then(success)
                 .catch(function (error) {
                     handleError(error, 'groupsService::getRecordSetsCount-failure');
                 });
    }

    /**
     * Recordset paging
     */
    $scope.getRecordPageTitle = function() {
        return pagingService.getPanelTitle(recordsPaging);
    };

    $scope.prevPageEnabled = function() {
        return pagingService.prevPageEnabled(recordsPaging);
    };

    $scope.nextPageEnabled = function() {
        return pagingService.nextPageEnabled(recordsPaging);
    };

    $scope.prevPage = function() {
        var startFrom = pagingService.getPrevStartFrom(recordsPaging);
        return recordsService
            .listRecordSetsByZone($scope.zoneId, recordsPaging.maxItems, startFrom, $scope.query, $scope.selectedRecordTypes.toString(), $scope.nameSort, $scope.recordTypeSort)
            .then(function(response) {
                recordsPaging = pagingService.prevPageUpdate(response.data.nextId, recordsPaging);
                updateRecordDisplay(response.data.recordSets);
            })
            .catch(function (error){
                handleError(error, 'recordsService::prevPage-failure');
            });
    };

    $scope.nextPage = function() {
        return recordsService
                .listRecordSetsByZone($scope.zoneId, recordsPaging.maxItems, recordsPaging.next, $scope.query, $scope.selectedRecordTypes.toString(), $scope.nameSort, $scope.recordTypeSort)
                .then(function(response) {
                var recordSets = response.data.recordSets;
                recordsPaging = pagingService.nextPageUpdate(recordSets, response.data.nextId, recordsPaging);

                if (recordSets.length > 0){
                    updateRecordDisplay(recordSets);
                }
            })
            .catch(function (error){
                handleError(error, 'recordsService::nextPage-failure');
            });
    };

    $scope.toggleNameSort = function() {
    $scope.recordTypeSort = "none"
    $scope.recordTypeSortSymbolDown = "toggle-off";
    $scope.recordTypeSortSymbolUp = "toggle-off";
        if ($scope.nameSort == "asc") {
            $scope.nameSort = "desc";
            $scope.nameSortSymbolDown = "toggle-on";
            $scope.nameSortSymbolUp = "toggle-off";
        } else {
            $scope.nameSort = "asc";
            $scope.nameSortSymbolDown = "toggle-off";
            $scope.nameSortSymbolUp = "toggle-on";
        }
        return $scope.refreshRecords();
    };

    $scope.toggleRecordTypeSort = function() {
        $scope.nameSort = ""
        $scope.nameSortSymbolDown = "toggle-off";
        $scope.nameSortSymbolUp = "toggle-off";
        if ($scope.recordTypeSort == "asc") {
            $scope.recordTypeSort = "desc";
            $scope.recordTypeSortSymbolDown = "toggle-on";
            $scope.recordTypeSortSymbolUp = "toggle-off";
        } else {
            $scope.recordTypeSort = "asc";
            $scope.recordTypeSortSymbolDown = "toggle-off";
            $scope.recordTypeSortSymbolUp = "toggle-on";
        }
        return $scope.refreshRecords();
    };

    $scope.toggleCheckedRecordType = function(recordType) {
        if($scope.selectedRecordTypes.includes(recordType)) {
            $scope.selectedRecordTypes.splice($scope.selectedRecordTypes.indexOf(recordType), 1);
        } else {
            $scope.selectedRecordTypes.push(recordType);
        }
    };

    /**
     * Record change paging
     */
    $scope.getChangePageTitle = function() {
        return pagingService.getPanelTitle(changePaging);
    };

    $scope.changePrevPageEnabled = function() {
        return pagingService.prevPageEnabled(changePaging);
    };

    $scope.changeNextPageEnabled = function() {
        return pagingService.nextPageEnabled(changePaging);
    };

    $scope.changePrevPage = function() {
        var startFrom = pagingService.getPrevStartFrom(changePaging);
        return recordsService
            .listRecordSetChanges($scope.zoneId, changePaging.maxItems, startFrom)
            .then(function(response) {
                changePaging = pagingService.prevPageUpdate(response.data.nextId, changePaging);
                updateChangeDisplay(response.data.recordSetChanges);
            })
            .catch(function (error) {
                handleError(error, 'recordsService::changePrevPage-failure');
            });
    };

    $scope.changeNextPage = function() {
        return recordsService
            .listRecordSetChanges($scope.zoneId, changePaging.maxItems, changePaging.next)
            .then(function(response) {
                var changes = response.data.recordSetChanges;
                changePaging = pagingService.nextPageUpdate(changes, response.data.nextId, changePaging);

                if(changes.length > 0 ){
                    updateChangeDisplay(changes);
                }
            })
            .catch(function (error) {
                handleError(error, 'recordsService::changeNextPage-failure');
            });
    };

    function profileSuccess(results) {
        if (results.data) {
            $scope.profile = results.data;
            $log.debug('profileService::getAuthenticatedUserData-success');
        }
    }

    function profileFailure(results) {
        handleError(results, 'profileService::getAuthenticatedUserData-catch');
    }

    loadZonesPromise = $timeout($scope.refreshZone, 0);
    loadRecordsPromise = $timeout($scope.refreshRecords, 0);
    $timeout($scope.refreshRecordChangesPreview, 0);
    $timeout($scope.refreshRecordChanges, 0);

    profileService.getAuthenticatedUserData()
        .then(profileSuccess, profileFailure)
        .catch(profileFailure);
});
